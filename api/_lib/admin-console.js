import { sendJson } from "./db.js";
import { STAFF_ROLES } from "./auth.js";
import { randomBytes, createHash, createHmac } from "node:crypto";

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
 photos:["super_admin","church_admin","registration_officer"],\n cards:["super_admin","church_admin","registration_officer"],
 website:["super_admin","church_admin"], ads:["super_admin","church_admin"], ai:["super_admin","church_admin"], analytics:["super_admin","church_admin","pastor"]
};
async function access(pool,subject,section){
 const r=await pool.query("SELECT id,full_name,role,is_active FROM public.user_profiles WHERE auth_subject=$1 LIMIT 1",[subject]);
 const p=r.rows[0];
 if(!p||!p.is_active||!STAFF_ROLES.has(p.role)){const e=new Error("Staff access is restricted to authorised church workers.");e.status=403;throw e;}
 if(!roles[section]?.includes(p.role)){const e=new Error("Your current staff role cannot access this section.");e.status=403;throw e;}
 return p;
}
export async function handleAdminConsole(req,res,identity,pool){
 try{
  const action=clean(req.method==="GET"?req.query?.section:req.body?.action,40);
  const section=req.method==="GET"?action:({
   service_create:"services",recurring_generate:"services",session_open:"services",session_close:"services",
   website_content_save:"website",ad_save:"ads",ad_toggle:"ads",ai_setting_save:"ai",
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
    const [r,schedule]=await Promise.all([
     pool.query("SELECT s.id,s.name,s.service_type,s.service_date,s.start_time,s.end_time,s.status,s.description,c.setting_value->>'opens_at' opens_at,c.setting_value->>'closes_at' closes_at FROM public.services s LEFT JOIN public.church_settings c ON c.setting_key='attendance_session:'||s.id::text ORDER BY s.service_date DESC,s.start_time DESC NULLS LAST LIMIT 100"),
     pool.query("SELECT setting_value FROM public.church_settings WHERE setting_key='recurring_service_schedule' LIMIT 1")
    ]);
    return sendJson(res,200,{ok:true,services:r.rows,recurringSchedule:schedule.rows[0]?.setting_value||{items:[]}});
   }
   if(section==="website"){
    const r=await pool.query("SELECT setting_key,setting_value,updated_at FROM public.church_settings WHERE setting_key LIKE 'site_content:%' ORDER BY setting_key");
    return sendJson(res,200,{ok:true,content:r.rows});
   }
   if(section==="ads"){
    const r=await pool.query("SELECT id,title,description,media_url,media_type,destination_url,active,starts_at,ends_at,sort_order,created_at FROM public.advertisements ORDER BY sort_order,created_at DESC");
    return sendJson(res,200,{ok:true,ads:r.rows});
   }
   if(section==="ai"){
    const r=await pool.query("SELECT setting_key,setting_value,updated_at FROM public.church_settings WHERE setting_key LIKE 'faithcity_ai:%' ORDER BY setting_key");
    return sendJson(res,200,{ok:true,settings:r.rows});
   }
   if(section==="analytics"){
    const [events,types,ads,registrations]=await Promise.all([
     pool.query("SELECT count(*)::int total,count(*) FILTER(WHERE created_at>=now()-interval '30 days')::int last_30_days,count(DISTINCT user_id)::int unique_users FROM public.activity_events"),
     pool.query("SELECT event_type,count(*)::int total FROM public.activity_events WHERE created_at>=now()-interval '30 days' GROUP BY event_type ORDER BY total DESC LIMIT 20"),
     pool.query("SELECT count(*) FILTER(WHERE event_type='ad_impression')::int impressions,count(*) FILTER(WHERE event_type='ad_click')::int clicks FROM public.activity_events WHERE created_at>=now()-interval '30 days'"),
     pool.query("SELECT count(*)::int total,count(*) FILTER(WHERE created_at>=now()-interval '30 days')::int last_30_days FROM public.memberships")
    ]);
    return sendJson(res,200,{ok:true,events:events.rows[0],types:types.rows,ads:ads.rows[0],registrations:registrations.rows[0],trackingNote:"Metrics reflect events currently recorded. Missing event instrumentation is not estimated."});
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
   if(section==="cards"){
    const r=await pool.query(`SELECT m.id,m.full_name,m.membership_number,m.photo_url,m.status,
      COALESCE(up.email,m.email,'') AS email,mc.id AS card_id,mc.issued_at,mc.expires_at
      FROM public.memberships m
      LEFT JOIN public.user_profiles up ON up.id=m.user_id
      LEFT JOIN LATERAL (SELECT id,issued_at,expires_at FROM public.membership_cards
        WHERE membership_id=m.id AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at>now())
        ORDER BY issued_at DESC LIMIT 1) mc ON true
      WHERE m.status='approved' ORDER BY m.full_name LIMIT 500`);
    const secret=process.env.CARD_SIGNING_SECRET||process.env.DATABASE_URL;
    const cards=[];
    for(const row of r.rows){
      let qrToken=null;
      if(row.card_id&&secret){
        qrToken="fc1."+row.card_id+"."+createHmac("sha256",secret).update("faithcity-membership-card:v1:"+row.card_id).digest("base64url");
        await pool.query("UPDATE public.membership_cards SET token_hash=$1 WHERE id=$2",[createHash("sha256").update(qrToken).digest("hex"),row.card_id]);
      }
      cards.push({...row,qr_token:qrToken});
    }
    return sendJson(res,200,{ok:true,cards});
   }
  }
  if(action==="recurring_generate"){
   const schedule=await pool.query("SELECT setting_value FROM public.church_settings WHERE setting_key='recurring_service_schedule' LIMIT 1");
   const items=schedule.rows[0]?.setting_value?.items||[];
   if(!items.length)return sendJson(res,409,{ok:false,error:"The recurring programme schedule has not been configured."});
   const generated=await pool.query(`
    WITH programme AS (
      SELECT * FROM jsonb_to_recordset($1::jsonb)
      AS x(name text, day text, time text, recurrence text, attendance boolean, check_in_opens text, check_in_closes text)
    ), dates AS (
      SELECT d::date AS service_date,
             extract(isodow FROM d)::int AS weekday,
             extract(day FROM d)::int AS day_of_month,
             (date_trunc('month',d::date)+interval '1 month - 1 day')::date AS month_end
      FROM generate_series(CURRENT_DATE,CURRENT_DATE+89,interval '1 day') d
    ), matches AS (
      SELECT p.*,dt.service_date
      FROM programme p CROSS JOIN dates dt
      WHERE dt.weekday = CASE p.day WHEN 'Monday' THEN 1 WHEN 'Tuesday' THEN 2 WHEN 'Wednesday' THEN 3 WHEN 'Thursday' THEN 4 WHEN 'Friday' THEN 5 WHEN 'Saturday' THEN 6 WHEN 'Sunday' THEN 7 ELSE 0 END
        AND (p.recurrence='weekly'
          OR (p.recurrence='first' AND dt.day_of_month<=7)
          OR (p.recurrence='last' AND (dt.service_date+7)>dt.month_end))
    )
    INSERT INTO public.services(name,service_type,service_date,start_time,status,description,created_by)
    SELECT m.name,'regular',m.service_date,m.time::time,'scheduled',
      CASE WHEN coalesce(m.attendance,false)
        THEN 'Recurring programme. Attendance QR enabled; check-in window '||coalesce(m.check_in_opens,'06:00')||'-'||coalesce(m.check_in_closes,'11:00')||' Africa/Lagos.'
        ELSE 'Recurring church programme. Africa/Lagos (WAT).' END,
      $2
    FROM matches m
    WHERE NOT EXISTS (
      SELECT 1 FROM public.services s
      WHERE lower(s.name)=lower(m.name) AND s.service_date=m.service_date AND s.start_time=m.time::time
    )
    RETURNING id,name,service_date
   `,[JSON.stringify(items),staff.id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,after_data) VALUES($1,'recurring_services_generated','service_schedule',$2::jsonb)",[staff.id,JSON.stringify({created:generated.rowCount,days:90})]);
   return sendJson(res,200,{ok:true,created:generated.rowCount,services:generated.rows,message:generated.rowCount+" upcoming service records generated. Existing records were preserved."});
  }
  if(action==="website_content_save"){
   const key=clean(req.body?.key,80),value=req.body?.value;
   if(!/^[a-z0-9_-]{2,80}$/.test(key)||value===undefined)return sendJson(res,400,{ok:false,error:"Enter a valid website content key and value."});
   const json=JSON.stringify(value);
   await pool.query("INSERT INTO public.church_settings(setting_key,setting_value,description,updated_by) VALUES($1,$2::jsonb,'Website content managed from Admin Dashboard',$3) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_by=EXCLUDED.updated_by,updated_at=now()",["site_content:"+key,json,staff.id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id,after_data) VALUES($1,'website_content_saved','site_content',$2,$3::jsonb)",[staff.id,key,json]);
   return sendJson(res,200,{ok:true,message:"Website content saved. Frontend display requires the matching site section to read this content key."});
  }
  if(action==="ad_save"){
   const id=clean(req.body?.id,40),title=clean(req.body?.title,180),description=clean(req.body?.description,1200),mediaUrl=clean(req.body?.mediaUrl,1500),mediaType=clean(req.body?.mediaType,20)||"image",destination=clean(req.body?.destinationUrl,1500),active=Boolean(req.body?.active);
   if(title.length<2||!["image","video"].includes(mediaType)||(mediaUrl&&!/^https:\/\//i.test(mediaUrl))||(destination&&!/^https:\/\//i.test(destination)))return sendJson(res,400,{ok:false,error:"Enter a title, valid media type and secure HTTPS URLs."});
   let r;
   if(id&&UUID.test(id))r=await pool.query("UPDATE public.advertisements SET title=$2,description=$3,media_url=$4,media_type=$5,destination_url=$6,active=$7 WHERE id=$1 RETURNING id,title,active",[id,title,description||null,mediaUrl||null,mediaType,destination||null,active]);
   else r=await pool.query("INSERT INTO public.advertisements(title,description,media_url,media_type,destination_url,active) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,title,active",[title,description||null,mediaUrl||null,mediaType,destination||null,active]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'advertisement_saved','advertisement',$2)",[staff.id,r.rows[0].id]);
   return sendJson(res,200,{ok:true,message:"Advertisement saved.",ad:r.rows[0]});
  }
  if(action==="ad_toggle"){
   const id=clean(req.body?.id,40);if(!UUID.test(id))return sendJson(res,400,{ok:false,error:"Choose a valid advertisement."});
   const r=await pool.query("UPDATE public.advertisements SET active=NOT active WHERE id=$1 RETURNING id,title,active",[id]);
   if(!r.rowCount)return sendJson(res,404,{ok:false,error:"Advertisement not found."});
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'advertisement_status_changed','advertisement',$2)",[staff.id,id]);
   return sendJson(res,200,{ok:true,message:"Advertisement status updated.",ad:r.rows[0]});
  }
  if(action==="ai_setting_save"){
   const key=clean(req.body?.key,60),value=req.body?.value;
   if(!["welcome_message","assistant_name","system_guidance","response_style","knowledge_notes","enabled"].includes(key)||value===undefined)return sendJson(res,400,{ok:false,error:"That AI setting is not supported."});
   const json=JSON.stringify(value);
   await pool.query("INSERT INTO public.church_settings(setting_key,setting_value,description,updated_by) VALUES($1,$2::jsonb,'FaithCity AI configuration',$3) ON CONFLICT(setting_key) DO UPDATE SET setting_value=EXCLUDED.setting_value,updated_by=EXCLUDED.updated_by,updated_at=now()",["faithcity_ai:"+key,json,staff.id]);
   await pool.query("INSERT INTO public.audit_logs(actor_user_id,action,entity_type,entity_id) VALUES($1,'faithcity_ai_setting_updated','faithcity_ai',$2)",[staff.id,key]);
   return sendJson(res,200,{ok:true,message:"AI setting saved. Confirm the AI API reads this configuration before expecting a live behaviour change."});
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
   const qrUrl="/members.html?serviceId="+encodeURIComponent(id)+"&token="+encodeURIComponent(token)+"#attendance";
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
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!allowed.includes(role))return sendJson(res,400,{ok:false,error:"Choose an existing account email and a role you are allowed to assign."});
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

  return sendJson(res,400,{ok:false,error:"Unsupported admin action."});
 }catch(error){if(error.status)return sendJson(res,error.status,{ok:false,error:error.message});console.error("FaithCity admin console:",error.message);return sendJson(res,500,{ok:false,error:"The admin request could not be completed. Please try again."});}
}