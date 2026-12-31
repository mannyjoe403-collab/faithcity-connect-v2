import { createHash, timingSafeEqual } from "node:crypto";
import { getPool, sendJson } from "../_lib/db.js";
import { requireSession } from "../_lib/auth.js";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash=value=>createHash("sha256").update(value).digest("hex");
function sameHash(a,b){if(typeof a!=="string"||typeof b!=="string"||!/^[a-f0-9]{64}$/i.test(a)||!/^[a-f0-9]{64}$/i.test(b))return false;return timingSafeEqual(Buffer.from(a,"hex"),Buffer.from(b,"hex"));}
export default async function handler(req,res){
 if(!["GET","POST"].includes(req.method)){res.setHeader("Allow","GET, POST");return sendJson(res,405,{ok:false,error:"Method not allowed"});}
 let client;
 try{
  const identity=await requireSession(req),pool=getPool();
  const profileResult=await pool.query("SELECT id FROM public.user_profiles WHERE auth_subject=$1 AND is_active=true LIMIT 1",[identity.sub]);
  const profile=profileResult.rows[0];if(!profile)return sendJson(res,403,{ok:false,error:"Your FaithCity account is not active."});
  const memberResult=await pool.query("SELECT id,membership_number,status FROM public.memberships WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1",[profile.id]);
  const member=memberResult.rows[0];if(!member||member.status!=="approved")return sendJson(res,403,{ok:false,error:"Only approved members can check in. Please contact the church office."});
  if(req.method==="GET"){
   const result=await pool.query(`SELECT s.id,s.name,s.service_type,s.service_date,s.start_time,s.end_time,
     c.setting_value->>'opens_at' AS opens_at,c.setting_value->>'closes_at' AS closes_at
     FROM public.services s JOIN public.church_settings c ON c.setting_key='attendance_session:'||s.id::text
     WHERE s.status='open' AND s.service_date=CURRENT_DATE
       AND (c.setting_value->>'opens_at')::timestamptz<=now()
       AND (c.setting_value->>'closes_at')::timestamptz>=now()
     ORDER BY s.start_time NULLS FIRST`);
   return sendJson(res,200,{ok:true,sessions:result.rows});
  }
  const serviceId=typeof req.body?.serviceId==="string"?req.body.serviceId:"";
  const token=typeof req.body?.token==="string"?req.body.token.trim():"";
  if(!UUID.test(serviceId)||token.length<24||token.length>512)return sendJson(res,400,{ok:false,error:"Scan the current service QR code and try again."});
  client=await pool.connect();await client.query("BEGIN");
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["faithcity:attendance:"+serviceId+":"+member.id]);
  const session=await client.query(`SELECT s.id,s.name,s.service_date,c.setting_value
    FROM public.services s JOIN public.church_settings c ON c.setting_key='attendance_session:'||s.id::text
    WHERE s.id=$1 AND s.status='open' AND s.service_date=CURRENT_DATE
      AND (c.setting_value->>'opens_at')::timestamptz<=now()
      AND (c.setting_value->>'closes_at')::timestamptz>=now()
    FOR UPDATE OF s`,[serviceId]);
  if(!session.rowCount){await client.query("ROLLBACK");return sendJson(res,410,{ok:false,error:"This attendance QR is not active. Please ask an usher for the current service QR."});}
  const config=session.rows[0].setting_value||{};
  if(!sameHash(config.token_hash,hash(token))){await client.query("ROLLBACK");return sendJson(res,403,{ok:false,error:"This QR code could not be verified. Scan the current service QR again."});}
  const prior=await client.query("SELECT id,checked_in_at FROM public.attendance WHERE service_id=$1 AND membership_id=$2 LIMIT 1",[serviceId,member.id]);
  if(prior.rowCount){await client.query("COMMIT");return sendJson(res,200,{ok:true,alreadyCheckedIn:true,checkedInAt:prior.rows[0].checked_in_at,serviceName:session.rows[0].name});}
  const inserted=await client.query(`INSERT INTO public.attendance(service_id,membership_id,check_in_method,checked_in_by,device_reference)
    VALUES($1,$2,'qr',$3,$4) RETURNING checked_in_at`,[serviceId,member.id,profile.id,typeof req.headers["user-agent"]==="string"?req.headers["user-agent"].slice(0,180):null]);
  await client.query("COMMIT");
  return sendJson(res,201,{ok:true,alreadyCheckedIn:false,checkedInAt:inserted.rows[0].checked_in_at,serviceName:session.rows[0].name});
 }catch(error){if(client)await client.query("ROLLBACK").catch(()=>{});if(error.status)return sendJson(res,error.status,{ok:false,error:error.message});console.error("FaithCity attendance check-in failed:",error.message);return sendJson(res,500,{ok:false,error:"We could not record your attendance right now. Please try again."});}
 finally{client?.release();}
}