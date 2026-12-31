import { randomBytes, createHash } from "node:crypto";
import { getPool, sendJson } from "../_lib/db.js";
import { requireSession, STAFF_ROLES } from "../_lib/auth.js";

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const clean=(v,max=200)=>typeof v==="string"?v.trim().slice(0,max):"";
const hash=v=>createHash("sha256").update(v).digest("hex");
const roles={
 overview:["super_admin","church_admin","pastor","registration_officer","attendance_officer","follow_up_officer","unit_leader"],
 services:["super_admin","church_admin","pastor","attendance_officer"],
 staff:["super_admin","church_admin"],
 reports:["super_admin","church_admin","pastor","registration_officer","attendance_officer","follow_up_officer"],
 announcements:["super_admin","church_admin","pastor"],
 settings:["super_admin","church_admin"],
 logs:["super_admin","church_admin"],
 visitors:["super_admin","church_admin","pastor","follow_up_officer"],
 units:["super_admin","church_admin","pastor","unit_leader"],
 photos:["super_admin","church_admin","registration_officer"]
};
async function access(pool,subject,section){
 const r=await pool.query("SELECT id,full_name,role,is_active FROM public.user_profiles WHERE auth_subject=$1 LIMIT 1",[subject]);
 const p=r.rows[0];
 if(!p||!p.is_active||!STAFF_ROLES.has(p.role)){const e=new Error("Staff access is restricted to authorised church workers.");e.status=403;throw e;}
 if(!roles[section]?.includes(p.role)){const e=new Error("Your current staff role cannot access this section.");e.status=403;throw e;}
 return p;
}
export default async function handler(req,res){
 if(!["GET","POST"].includes(req.method)){res.setHeader("Allow","GET, POST");return sendJson(res,405,{ok:false,error:"Method not allowed"});}
 try{
  const identity=await requireSession(req),pool=getPool();
  const action=clean(req.method==="GET"?req.query?.section:req.body?.action,40);
  const section=req.method==="GET"?action:({
   service_create:"services",session_open:"services",session_close:"services",
   announcement_create:"announcements",setting_update:"settings",
   photo_assign:"photos",unit_create:"units",role_assign:"staff"
  })[action];
  if(!section||!roles[section])return sendJson(res,400,{ok:false,error:"Choose a valid admin section or action."});
  const staff=await access(pool,identity.sub,section);
  if(req.method==="GET"){
   if(section==="overview"){
    const [members,services,attendance,visitors,staffCount,recent]=await Promise.all([
     pool.query("SELECT count(*)::int total,count(*) FILTER(WHERE status='pending')::int pending,count(*) FILTER(WHERE status='approved')::int approved,count(*) FILTER(WHERE status='suspended')::int suspended FROM public.memberships"),
     pool.query("SELECT count(*)::int total,count(*) FILTER(WHERE service_date>=CURRENT_DATE AND status IN ('scheduled','open'))::int upcoming,count(*) FILTER(WHERE status='open')::int open FROM public.services"),
     pool.query("SELECT count(*)::int total,count(*) FILTER(WHERE checked_in_at::date=CURRENT_DATE)::int today FROM public.attendance"),
     pool.query("SELECT count(*)::int total,count(*) FILTER(WHERE status='new')::int new FROM public.visitors"),
     pool.query("SELECT count(*)::int total FROM public.user_profiles WHERE is_active=true AND role<>'member'"),
     pool.query("SELECT action,entity_type,entity_id,created_at FROM public.audit_logs ORDER BY created_at DESC LIMIT 8")
    ]);
    return sendJson(res,200,{ok:true,staff:{fullName:staff.full_name,role:staff.role},stats:{members:members.rows[0],services:services.rows[0],attendance:attendance.rows[0],visitors:visitors.rows[0],staff:staffCount.rows[0]},recent:recent.rows});
   }
   if(section==="services"){
    const r=await pool.query("SELECT s.id,s.name,s.service_type,s.service_date,s.start_time,s.end_time,s.status,s.description,c.setting_value->>'opens_at' opens_at,c.setting_value->>'closes_at' closes_at FROM public.services s LEFT JOIN public.church_settings c ON c.setting_key='attendance_session:'||s.id::text ORDER BY s.service_date DESC,s.start_time DESC NULLS LAST LIMIT 100");
    return sendJson(res,200,{ok:true,services:r.rows});
   }
   if(section==="staff"){
    const r=await pool.query("SELECT id,full_name,email,phone,role,is_active,last_login_at,created_at FROM public.user_profiles WHERE role<>'member' ORDER BY role,full_name LIMIT 200");
    return sendJson(res,200,{ok:true,staff:r.rows});
   }
   if(section==="reports"){
    const [summary,byService,monthly]=await Promise.all([
     pool.query("SELECT count(*)::int total_checkins,count(DISTINCT membership_id)::int unique_members,count(*) FILTER(WHERE checked_in_at>=now()-interval '30 days')::int last_30_days FROM public.attendance"),
     pool.query("SELECT s.id,s.name,s.service_date,count(a.id)::int attendance FROM public.services s LEFT JOIN public.attendance a ON a.service_id=s.id GROUP BY s.id ORDER BY s.service_date DESC LIMIT 30"),
     pool.query("SELECT to_char(date_trunc('month',checked_in_at),'Mon YYYY') month,count(*)::int total FROM public.attendance WHERE checked_in_at>=now()-interval '12 months' GROUP BY 1 ORDER BY min(date_trunc('month',checked_in_at))")
    ]);
    return sendJson(res,200,{ok:true,summary:summary.rows[0],byService:byService.rows,monthly:monthly.rows});
   }
   if(section==="announcements"){
    const r=await pool.query("SELECT id,body,visibility,created_at,author_id FROM public.community_posts ORDER BY created_at DESC LIMIT 100");
    return sendJson(res,200,{ok:true,announcements:r.rows});
   }
   if(section==="settings"){
    const r=await pool.query("SELECT setting_key,setting_value,description,updated_at FROM public.church_settings WHERE setting_key NOT LIKE 'attendance_session:%' ORDER BY setting_key");
    return sendJson(res,200,{ok:true,settings:r.rows});
   }
   if(section==="logs"){
    const r=await pool.query("SELECT a.action,a.entity_type,a.entity_id,a.created_at,p.full_name actor FROM public.audit_logs a LEFT JOIN public.user_profiles p ON p.id=a.actor_user_id ORDER BY a.created_at DESC LIMIT 100");
    return sendJson(res,200,{ok:true,logs:r.rows});
   }
   if(section==="visitors"){
    const r=await pool.query("SELECT id,visitor_number,full_name,phone,email,visit_date,service_name,status,follow_up_consent,notes FROM public.visitors ORDER BY visit_date DESC LIMIT 150");
    return sendJson(res,200,{ok:true,visitors:r.rows});
   }
   if(section==="units"){
    const r=await pool.query("SELECT u.id,u.name,u.description,u.is_active,p.full_name leader,(SELECT count(*)::int FROM public.unit_memberships um WHERE um.unit_id=u.id AND um.status='active') members FROM public.church_units u LEFT JOIN public.user_profiles p ON p.id=u.leader_user_id ORDER BY u.name");
    return sendJson(res,200,{ok:true,units:r.rows});
   }
   if(section==="photos"){
    const r=await pool.query("SELECT id,membership_number,full_name,photo_url,status FROM public.memberships ORDER BY full_name LIMIT 300");
    return sendJson(res,200,{ok:true,members:r.rows});
   }
  }
  if(action==="service_create"){
   const name=clean(req.body?.name,120),type=clean(req.body?.serviceType,60)||"regular",date=clean(req.body?.date,10),start=clean(req.body?.startTime,8),end=clean(req.body?.endTime,8),description=clean(req.body?.description,1000);
   if(name.length<3||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date))return sendJson(res,400,{ok:false,error:"Enter a service name and valid date."});
   const r=await pool.query("INSERT INTO public.services(name,service_type,service_date,start_time,end_time,status,description,created_by) VALUES($1,$2,$3,$4::time,$5::time,'scheduled',$6,$7) RETURNING id,name,service_date,status",[name,type,date,start||null,end||null,description||null,staff.id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'service_created','service',$2,$3::jsonb)",[staff.id,r.rows[0].id,JSON.stringify(r.rows[0])]);
   return sendJson(res,201,{ok:true,service:r.rows[0],message:"Service created."});
  }
  if(action==="session_open"){
   const id=clean(req.body?.serviceId,40),opens=clean(req.body?.opensAt,40),closes=clean(req.body?.closesAt,40);
   if(!UUID.test(id)||!opens||!closes||!Number.isFinite(Date.parse(opens))||!Number.isFinite(Date.parse(closes))||Date.parse(closes)<=Date.parse(opens))return sendJson(res,400,{ok:false,error:"Choose a valid service and attendance opening and closing times."});
   const svc=await pool.query("SELECT id,name,service_date,status FROM public.services WHERE id=$1",[id]);
   if(!svc.rowCount)return sendJson(res,404,{ok:false,error:"Service not found."});
   if(svc.rows[0].status==="completed"||svc.rows[0].status==="cancelled")return sendJson(res,409,{ok:false,error:"A completed or cancelled service cannot be opened."});
   const token=randomBytes(32).toString("base64url");
   await pool.query("INSERT INTO public.church_settings(setting_key,setting_value,description,updated_by) VALUES($1,$2::jsonb,'Secure attendance QR session',$3) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,description=EXCLUDED.description,updated_by=EXCLUDED.updated_by,updated_at=now()",["attendance_session:"+id,JSON.stringify({token_hash:hash(token),opens_at:new Date(opens).toISOString(),closes_at:new Date(closes).toISOString()}),staff.id]);
   await pool.query("UPDATE public.services SET status='open',updated_at=now() WHERE id=$1",[id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'attendance_session_opened','service',$2,$3::jsonb)",[staff.id,id,JSON.stringify({opens_at:opens,closes_at:closes})]);
   const qrUrl="/members.html#attendance?serviceId="+encodeURIComponent(id)+"&token="+encodeURIComponent(token);
   return sendJson(res,200,{ok:true,token,qrUrl,service:svc.rows[0],message:"Attendance session opened. Copy or display this QR URL now; the raw token is shown only once."});
  }
  if(action==="session_close"){
   const id=clean(req.body?.serviceId,40);if(!UUID.test(id))return sendJson(res,400,{ok:false,error:"Choose a valid service."});
   await pool.query("UPDATE public.services SET status='completed',updated_at=now() WHERE id=$1",[id]);
   await pool.query("DELETE FROM public.church_settings WHERE setting_key=$1",["attendance_session:"+id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'attendance_session_closed','service',$2)",[staff.id,id]);
   return sendJson(res,200,{ok:true,message:"Attendance session closed and its QR token revoked."});
  }
  if(action==="announcement_create"){
   const body=clean(req.body?.body,3000);if(body.length<5)return sendJson(res,400,{ok:false,error:"Write an announcement of at least 5 characters."});
   const r=await pool.query("INSERT INTO public.community_posts(author_id,body,visibility) VALUES($1,$2,'members') RETURNING id,body,created_at",[staff.id,body]);
   const notified=await pool.query("INSERT INTO public.notifications(user_id,title,message,notification_type,action_url) SELECT id,'Faith City announcement',$1,'announcement','/members.html#notifications' FROM public.user_profiles WHERE is_active=true AND role='member' RETURNING id",[body]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'announcement_published','community_post',$2,$3::jsonb)",[staff.id,r.rows[0].id,JSON.stringify({notifications_created:notified.rowCount})]);
   return sendJson(res,201,{ok:true,announcement:r.rows[0],notified:notified.rowCount,message:"Announcement published to member space."});
  }
  if(action==="setting_update"){
   const key=clean(req.body?.key,100),value=req.body?.value;
   if(!/^(office_hours|church_phone|church_email|church_address|announcement_banner|registration_open|maintenance_mode)$/.test(key))return sendJson(res,400,{ok:false,error:"That setting is not editable here."});
   const json=JSON.stringify(value??null);
   await pool.query("INSERT INTO public.church_settings(setting_key,setting_value,description,updated_by) VALUES($1,$2::jsonb,'Updated from Admin Dashboard',$3) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_by=EXCLUDED.updated_by,updated_at=now()",[key,json,staff.id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'church_setting_updated','church_setting',$2,$3::jsonb)",[staff.id,key,json]);
   return sendJson(res,200,{ok:true,message:"Setting saved."});
  }
  if(action==="photo_assign"){
   const id=clean(req.body?.membershipId,40),url=clean(req.body?.photoUrl,1500);
   if(!UUID.test(id)|| (url && (!/^https:\/\//i.test(url)||url.length>1500)))return sendJson(res,400,{ok:false,error:"Choose a member and use a secure HTTPS photo URL."});
   const r=await pool.query("UPDATE public.memberships SET photo_url=$2,updated_at=now() WHERE id=$1 RETURNING id,full_name,photo_url",[id,url||null]);
   if(!r.rowCount)return sendJson(res,404,{ok:false,error:"Member not found."});
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'member_photo_reference_updated','membership',$2,$3::jsonb)",[staff.id,id,JSON.stringify({photo_url:url||null})]);
   return sendJson(res,200,{ok:true,message:"Member photo reference saved. Use only the original photograph supplied for this member.",member:r.rows[0]});
  }
  if(action==="unit_create"){
   const name=clean(req.body?.name,100),description=clean(req.body?.description,500);
   if(name.length<2)return sendJson(res,400,{ok:false,error:"Enter a unit name."});
   const r=await pool.query("INSERT INTO public.church_units(name,description) VALUES($1,$2) RETURNING id,name,is_active",[name,description||null]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'church_unit_created','church_unit',$2)",[staff.id,r.rows[0].id]);
   return sendJson(res,201,{ok:true,unit:r.rows[0],message:"Church unit created."});
  }

  if(action==="role_assign"){
   if(!["super_admin","church_admin"].includes(staff.role))return sendJson(res,403,{ok:false,error:"Only church administrators can assign staff roles."});
   const email=clean(req.body?.email,180).toLowerCase(),role=clean(req.body?.role,60);
   const allowed=staff.role==="super_admin"?["church_admin","registration_officer","attendance_officer","follow_up_officer","unit_leader","pastor","member"]:["registration_officer","attendance_officer","follow_up_officer","unit_leader","pastor","member"];
   if(!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(email)||!allowed.includes(role))return sendJson(res,400,{ok:false,error:"Choose an existing account email and a role you are allowed to assign."});
   const target=await pool.query("SELECT id,full_name,role FROM public.user_profiles WHERE lower(email)=lower($1) AND is_active=true LIMIT 1",[email]);
   if(!target.rowCount)return sendJson(res,404,{ok:false,error:"No active FaithCity account was found for that email."});
   if(target.rows[0].id===staff.id)return sendJson(res,400,{ok:false,error:"You cannot change your own administrator role here."});
   const roleRow=await pool.query("SELECT id FROM public.app_roles WHERE role_key=$1 LIMIT 1",[role]);
   if(!roleRow.rowCount)return sendJson(res,400,{ok:false,error:"That role is not configured in the church role list."});
   await pool.query("UPDATE public.user_profiles SET role=$2,updated_at=now() WHERE id=$1",[target.rows[0].id,role]);
   await pool.query("INSERT INTO public.user_role_assignments(user_id,role_id,assigned_by) SELECT $1,$2,$3 WHERE NOT EXISTS(SELECT 1 FROM public.user_role_assignments WHERE user_id=$1 AND role_id=$2)",[target.rows[0].id,roleRow.rows[0].id,staff.id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'staff_role_assigned','user_profile',$2,$3::jsonb)",[staff.id,target.rows[0].id,JSON.stringify({email,role})]);
   return sendJson(res,200,{ok:true,message:"Staff role updated for "+target.rows[0].full_name+"."});
  }
\n  return sendJson(res,400,{ok:false,error:"Unsupported admin action."});
 }catch(error){if(error.status)return sendJson(res,error.status,{ok:false,error:error.message});console.error("FaithCity admin console:",error.message);return sendJson(res,500,{ok:false,error:"The admin request could not be completed. Please try again."});}
}