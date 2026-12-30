import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { analyzePointAlerts } from './point-alerts.mjs';
import { validDay,monthPeriod,summarizeCalendar } from './calendar.mjs';

export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new AppError(status, message); };
export const text = (value, label, max, required = false) => {
  if (typeof value !== 'string') fail(400, label + ': valor inválido.');
  const v = value.trim();
  if (v.length > max || (required && !v)) fail(400, label + ': confira o preenchimento.');
  return v;
};
export function code(value) {
  const v = text(value, 'Código da empresa', 40, true).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(v)) fail(400, 'Código da empresa inválido.');
  return v;
}
export function uid(value) {
  const v = text(value, 'Identificador de conta', 128, true);
  if (!/^[A-Za-z0-9_-]+$/.test(v)) fail(400, 'Identificador de conta inválido.');
  return v;
}
const now = () => new Date().toISOString();
const info = row => ({ ...row, profile: JSON.parse(row.profile) });
const SERVICE_MODES=new Set(['proprio','assistido']);
const RH_KINDS=new Set(['empresa','ws']);
function serviceMode(value){if(!SERVICE_MODES.has(value))fail(400,'Modalidade de atendimento inválida.');return value;}
function rhKind(value){if(!RH_KINDS.has(value))fail(400,'Tipo de acesso RH inválido.');return value;}
function whatsapp(value){
  const v=text(value??'','WhatsApp',32);
  if(!v)return '';
  if(!/^\+?[\d().\s-]+$/.test(v))fail(400,'Informe um número de WhatsApp válido.');
  let digits=v.replace(/\D/g,'');
  if(!v.startsWith('+')){
    if(!/^([1-9]\d)\d{8,9}$/.test(digits))fail(400,'Informe DDD e telefone ou o número internacional com +.');
    digits='55'+digits;
  }
  if(!/^[1-9]\d{7,14}$/.test(digits))fail(400,'WhatsApp inválido.');
  if(digits.startsWith('55')&&!/^55[1-9]\d\d{8,9}$/.test(digits))fail(400,'Informe DDD e telefone brasileiro.');
  return '+'+digits;
}
function contactEmail(value){
  const v=text(value??'','E-mail de contato',254);
  if(v&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v))fail(400,'E-mail de contato inválido.');
  return v;
}
function driverProfile(body){
  const profile={name:text(body.name,'Nome',120,true),registration:text(body.registration??'','Matrícula',50),
    cargo:text(body.cargo??'Motorista','Cargo',100),admission:text(body.admission??'','Admissão',10),
    unit:text(body.unit??'','Unidade',120),vehicles:text(body.vehicles??'','Veículos',500),
    whatsapp:whatsapp(body.whatsapp),contact_email:contactEmail(body.contact_email)};
  if(profile.admission&&!validDay(profile.admission))fail(400,'Data de admissão inválida.');
  return profile;
}
const correctionTypes = ['inicio_jornada','inicio_refeicao','fim_refeicao','inicio_repouso','fim_repouso','fim_jornada','outro'];

const punchTypes = new Set(correctionTypes);
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function onlyFields(body,allowed) {
  if(Object.keys(body).some(k=>!allowed.includes(k)))fail(400,'Campos não permitidos. O controle empresarial recebe somente dados de marcação.');
}
function punchPayload(body) {
  onlyFields(body,['event_id','event_type','captured_at','offset_minutes']);
  const event_id=body.event_id, event_type=body.event_type, captured_at=body.captured_at, offset_minutes=body.offset_minutes;
  if (typeof event_id!=='string'||!uuidPattern.test(event_id)||!punchTypes.has(event_type)) fail(400,'Identificador ou tipo de marcação inválido.');
  if (typeof captured_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(captured_at)||!Number.isFinite(Date.parse(captured_at))||new Date(captured_at).toISOString()!==captured_at) fail(400,'Horário de captura inválido.');
  if (!Number.isInteger(offset_minutes)||Math.abs(offset_minutes)>840) fail(400,'Fuso horário inválido.');
  return {event_id,event_type,captured_at,offset_minutes};
}
function punchDigest(p) {
  return createHash('sha256').update(JSON.stringify([p.company_id,p.uid,p.event_id,p.event_type,p.captured_at,p.offset_minutes,p.received_at,p.receipt_id,p.clock_status]),'utf8').digest('hex');
}
function cursorEncode(p) { return Buffer.from(JSON.stringify([p.received_at,p.receipt_id])).toString('base64url'); }
function cursorDecode(value) {
  if (!value) return null;
  try {
    if (typeof value!=='string'||value.length>256||!/^[A-Za-z0-9_-]+$/.test(value)) throw Error();
    const [at,id]=JSON.parse(Buffer.from(value,'base64url').toString('utf8'));
    if(typeof at!=='string'||!Number.isFinite(Date.parse(at))||new Date(at).toISOString()!==at||typeof id!=='string'||!uuidPattern.test(id))throw Error();
    return [at,id];
  } catch { fail(400,'Cursor de histórico inválido.'); }
}

function reportPeriod(from,to) {
  const valid=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d+'T00:00:00.000Z'))&&new Date(d+'T00:00:00.000Z').toISOString().slice(0,10)===d;
  if(!valid(from)||!valid(to)||from>to||(Date.parse(to)-Date.parse(from))/86400000>61)fail(400,'Informe um período válido de até 62 dias.');
  return {from,to};
}
function requestedTime(value) {
  const s=text(value,'Horário solicitado',40,true);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString()!==s)fail(400,'Horário solicitado inválido.');
  if(Date.parse(s)>Date.now()+60000)fail(400,'Horário solicitado não pode estar no futuro.');
  return s;
}

export function createStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, profile TEXT NOT NULL, created_at TEXT NOT NULL,
      service_mode TEXT NOT NULL DEFAULT 'proprio' CHECK(service_mode IN ('proprio','assistido'))
    );
    CREATE TABLE IF NOT EXISTS members (
      company_id TEXT NOT NULL REFERENCES companies(id), uid TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('rh','motorista')),
      status TEXT NOT NULL CHECK(status IN ('convidado','ativo','encerrado')),
      profile TEXT NOT NULL, created_at TEXT NOT NULL, accepted_at TEXT, ended_at TEXT,
      rh_kind TEXT CHECK(rh_kind IN ('empresa','ws')),
      PRIMARY KEY(company_id,uid)
    );
    CREATE TABLE IF NOT EXISTS corrections (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, uid TEXT NOT NULL,
      kind TEXT NOT NULL, event_type TEXT NOT NULL, original_at TEXT, requested_at TEXT NOT NULL,
      reason TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pendente','aprovada','recusada')),
      created_at TEXT NOT NULL, reviewed_at TEXT, reviewed_by TEXT, review_note TEXT,
      FOREIGN KEY(company_id,uid) REFERENCES members(company_id,uid)
    );
    CREATE TABLE IF NOT EXISTS audit (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL REFERENCES companies(id),
      actor_uid TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, at TEXT NOT NULL, detail TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS punches (
      company_id TEXT NOT NULL, uid TEXT NOT NULL, event_id TEXT NOT NULL,
      event_type TEXT NOT NULL, captured_at TEXT NOT NULL, offset_minutes INTEGER NOT NULL,
      received_at TEXT NOT NULL, receipt_id TEXT NOT NULL UNIQUE,
      clock_status TEXT NOT NULL CHECK(clock_status IN ('normal','revisar')),
      digest TEXT NOT NULL,
      PRIMARY KEY(company_id,uid,event_id),
      FOREIGN KEY(company_id,uid) REFERENCES members(company_id,uid)
    );
    CREATE TABLE IF NOT EXISTS punch_adjustments (
      id TEXT PRIMARY KEY, correction_id TEXT NOT NULL UNIQUE REFERENCES corrections(id),
      company_id TEXT NOT NULL, uid TEXT NOT NULL, original_event_id TEXT,
      event_type TEXT NOT NULL, effective_at TEXT NOT NULL, offset_minutes INTEGER NOT NULL,
      approved_at TEXT NOT NULL, reviewed_by TEXT NOT NULL,
      FOREIGN KEY(company_id,uid) REFERENCES members(company_id,uid),
      FOREIGN KEY(company_id,uid,original_event_id) REFERENCES punches(company_id,uid,event_id),
      UNIQUE(company_id,uid,original_event_id)
    );
    CREATE TRIGGER IF NOT EXISTS adjustments_no_update BEFORE UPDATE ON punch_adjustments
      BEGIN SELECT RAISE(ABORT,'Ajuste aprovado não pode ser alterado'); END;
    CREATE TRIGGER IF NOT EXISTS adjustments_no_delete BEFORE DELETE ON punch_adjustments
      BEGIN SELECT RAISE(ABORT,'Ajuste aprovado não pode ser excluído'); END;
    CREATE INDEX IF NOT EXISTS adjustments_member_time ON punch_adjustments(company_id,uid,effective_at);
    CREATE INDEX IF NOT EXISTS punches_member_time ON punches(company_id,uid,captured_at);
    CREATE INDEX IF NOT EXISTS punches_company_received ON punches(company_id,received_at DESC,receipt_id DESC);
    CREATE INDEX IF NOT EXISTS punches_member_received ON punches(company_id,uid,received_at DESC,receipt_id DESC);
    CREATE TRIGGER IF NOT EXISTS punches_no_update BEFORE UPDATE ON punches
      BEGIN SELECT RAISE(ABORT,'Marcação original não pode ser alterada'); END;
    CREATE TRIGGER IF NOT EXISTS punches_no_delete BEFORE DELETE ON punches
      BEGIN SELECT RAISE(ABORT,'Marcação original não pode ser excluída'); END;
    CREATE TABLE IF NOT EXISTS point_alerts (
      id TEXT PRIMARY KEY, company_id TEXT NOT NULL, uid TEXT NOT NULL,
      alert_key TEXT NOT NULL, code TEXT NOT NULL, anchor_id TEXT NOT NULL,
      anchor_at TEXT NOT NULL, local_day TEXT NOT NULL, reason TEXT NOT NULL,
      created_at TEXT NOT NULL, resolved_at TEXT,
      UNIQUE(company_id,uid,alert_key),
      FOREIGN KEY(company_id,uid) REFERENCES members(company_id,uid)
    );
    CREATE TABLE IF NOT EXISTS point_alert_reads (
      alert_id TEXT NOT NULL REFERENCES point_alerts(id), rh_uid TEXT NOT NULL,
      read_at TEXT NOT NULL, PRIMARY KEY(alert_id,rh_uid)
    );
    CREATE TABLE IF NOT EXISTS calendar_days_off (
      company_id TEXT NOT NULL, uid TEXT NOT NULL, day TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pendente','confirmada','recusada','cancelada')),
      request_note TEXT NOT NULL, decision_note TEXT NOT NULL,
      requested_by TEXT NOT NULL, updated_by TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version>=1),
      PRIMARY KEY(company_id,uid,day),
      FOREIGN KEY(company_id,uid) REFERENCES members(company_id,uid)
    );
    CREATE INDEX IF NOT EXISTS calendar_off_company_day ON calendar_days_off(company_id,day,status);
    CREATE INDEX IF NOT EXISTS point_alerts_company ON point_alerts(company_id,resolved_at,created_at);
    CREATE INDEX IF NOT EXISTS members_uid ON members(uid);
    CREATE INDEX IF NOT EXISTS corrections_company ON corrections(company_id,created_at);
  `);
  // Additive migrations retain existing accounts, company data and audit history.
  if(!db.prepare('PRAGMA table_info(companies)').all().some(c=>c.name==='service_mode'))
    db.exec("ALTER TABLE companies ADD COLUMN service_mode TEXT NOT NULL DEFAULT 'proprio' CHECK(service_mode IN ('proprio','assistido'))");
  if(!db.prepare('PRAGMA table_info(members)').all().some(c=>c.name==='rh_kind'))
    db.exec("ALTER TABLE members ADD COLUMN rh_kind TEXT CHECK(rh_kind IN ('empresa','ws'))");
  db.exec("UPDATE members SET rh_kind='empresa' WHERE role='rh' AND rh_kind IS NULL");
  // Additive migration: older review records retain their original contents and are not silently applied.
  const columns=db.prepare('PRAGMA table_info(corrections)').all().map(c=>c.name);
  if(!columns.includes('original_event_id'))db.exec('ALTER TABLE corrections ADD COLUMN original_event_id TEXT');
  if(!columns.includes('offset_minutes'))db.exec('ALTER TABLE corrections ADD COLUMN offset_minutes INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS corrections_member_original ON corrections(company_id,uid,original_event_id,status)');
  const get = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  function tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r=fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  function audit(c,actor,action,target,detail={}) { run('INSERT INTO audit VALUES (?,?,?,?,?,?,?)',randomUUID(),c,actor,action,target,now(),JSON.stringify(detail)); }
  function member(c,u,active=false,role=null) {
    const m=get('SELECT * FROM members WHERE company_id=? AND uid=?',c,u);
    if (!m || (active && m.status !== 'ativo') || (role && m.role !== role)) fail(403,'Acesso não autorizado para esta empresa.');
    if(m.role==='rh'&&m.rh_kind==='ws'&&m.status==='ativo'&&get('SELECT service_mode FROM companies WHERE id=?',c)?.service_mode!=='assistido')fail(403,'Atendimento WS indisponível.');
    return info(m);
  }
  function company(c) { const r=get('SELECT * FROM companies WHERE id=?',c); if(!r) fail(404,'Empresa indisponível.'); return info(r); }
  function internalRh(c,u){
    const m=member(c,u,true,'rh');
    if(m.rh_kind!=='empresa')fail(403,'Esta operação exige o RH da empresa. Contate o responsável autorizado.');
    return m;
  }
  // Operations below are deliberately only exposed by a trusted operator CLI,
  // never by an authenticated application's API routes.
  function provision(c,name,admin,{mode='proprio',kind=mode==='assistido'?'ws':'empresa',actor=admin,reference='Provisionamento inicial'}={}) {
    c=code(c);name=text(name,'Nome da empresa',120,true);admin=uid(admin);actor=uid(actor);
    mode=serviceMode(mode);kind=rhKind(kind);reference=text(reference,'Referência da autorização',250,true);
    if(kind==='ws'&&mode!=='assistido')fail(409,'Atendimento WS requer modalidade assistida.');
    return tx(() => {
      if(get('SELECT id FROM companies WHERE id=?',c))fail(409,'Empresa já cadastrada.');
      const stamp=now();
      run('INSERT INTO companies (id,name,profile,created_at,service_mode) VALUES (?,?,?,?,?)',c,name,JSON.stringify({unit:'',rules:'',contacts:'',notices:'',documents:''}),stamp,mode);
      run('INSERT INTO members (company_id,uid,role,status,profile,created_at,accepted_at,ended_at,rh_kind) VALUES (?,?,?,?,?,?,?,?,?)',c,admin,'rh','ativo',JSON.stringify({name:kind==='ws'?'Operador WS':'Responsável de RH',registration:'',cargo:'RH',admission:'',unit:'',vehicles:''}),stamp,stamp,null,kind);
      audit(c,actor,'empresa_provisionada',admin,{mode,kind,reference});
      return company(c);
    });
  }
  function assignRh(c,target,{kind,actor,reference,name}){
    c=code(c);target=uid(target);actor=uid(actor);kind=rhKind(kind);
    reference=text(reference,'Referência da autorização',250,true);name=text(name??(kind==='ws'?'Operador WS':'Responsável de RH'),'Nome',120,true);
    return tx(()=>{
      const co=company(c);
      if(kind==='ws'&&co.service_mode!=='assistido')fail(409,'Empresa não está no atendimento assistido.');
      const previous=get('SELECT * FROM members WHERE company_id=? AND uid=?',c,target);
      if(previous&&(previous.role!=='rh'||previous.status==='ativo'||previous.rh_kind!==kind))fail(409,'Conta já vinculada; não é possível trocar sua função ou origem.');
      const stamp=now(),profile=JSON.stringify({name,registration:'',cargo:'RH',admission:'',unit:'',vehicles:''});
      if(previous)run("UPDATE members SET status='ativo',profile=?,accepted_at=?,ended_at=NULL WHERE company_id=? AND uid=?",profile,stamp,c,target);
      else run('INSERT INTO members (company_id,uid,role,status,profile,created_at,accepted_at,ended_at,rh_kind) VALUES (?,?,?,?,?,?,?,?,?)',c,target,'rh','ativo',profile,stamp,stamp,null,kind);
      audit(c,actor,'acesso_rh_concedido',target,{kind,reference,reactivated:!!previous});
      return {ok:true};
    });
  }
  function revokeRh(c,target,{actor,reference}){
    c=code(c);target=uid(target);actor=uid(actor);reference=text(reference,'Referência da revogação',250,true);
    return tx(()=>{
      const m=member(c,target,true,'rh');
      run("UPDATE members SET status='encerrado',ended_at=? WHERE company_id=? AND uid=?",now(),c,target);
      audit(c,actor,'acesso_rh_revogado',target,{kind:m.rh_kind,reference});return {ok:true};
    });
  }
  function setServiceMode(c,mode,{actor,reference}){
    c=code(c);mode=serviceMode(mode);actor=uid(actor);reference=text(reference,'Referência da autorização',250,true);
    return tx(()=>{
      const co=company(c);run('UPDATE companies SET service_mode=? WHERE id=?',mode,c);
      // Ending service revokes all WS operator access in the same transaction.
      if(mode==='proprio')for(const r of all("SELECT uid FROM members WHERE company_id=? AND role='rh' AND rh_kind='ws' AND status='ativo'",c)){
        run("UPDATE members SET status='encerrado',ended_at=? WHERE company_id=? AND uid=?",now(),c,r.uid);
        audit(c,actor,'acesso_rh_revogado',r.uid,{kind:'ws',reference});
      }
      audit(c,actor,'modalidade_atualizada',c,{previous:co.service_mode,current:mode,reference});return {ok:true};
    });
  }
  function scanCompanyAlerts(c,nowMs=Date.now()){
    const stamp=new Date(nowMs).toISOString();
    let skipped=0;
    for(const worker of all("SELECT uid FROM members WHERE company_id=? AND role='motorista' AND status!='convidado'",c)){
      const u=worker.uid;
      // Complete effective history for each worker in this pilot: never resolve on a truncated scan.
      const events=all(`SELECT 'p:'||p.event_id AS id,p.event_type,p.captured_at AS at,p.offset_minutes,p.received_at AS available_at
        FROM punches p WHERE p.company_id=? AND p.uid=? AND NOT EXISTS (
          SELECT 1 FROM punch_adjustments a WHERE a.company_id=p.company_id AND a.uid=p.uid AND a.original_event_id=p.event_id)
        UNION ALL
        SELECT 'a:'||id,event_type,effective_at,offset_minutes,approved_at
        FROM punch_adjustments WHERE company_id=? AND uid=?
        ORDER BY at,id LIMIT 20001`,c,u,c,u);
      if(events.length>20000){skipped++;continue;}
      const found=analyzePointAlerts(events,{nowMs});
      const keys=new Set(found.map(a=>a.key));
      const existing=all('SELECT id,alert_key,resolved_at FROM point_alerts WHERE company_id=? AND uid=?',c,u);
      const byKey=new Map(existing.map(a=>[a.alert_key,a]));
      for(const a of found){
        const old=byKey.get(a.key);
        if(old&&!old.resolved_at){
          run('UPDATE point_alerts SET reason=? WHERE id=?',a.reason,old.id);continue;
        }
        if(!a.ready)continue;
        if(old){
          run('UPDATE point_alerts SET reason=?,resolved_at=NULL,created_at=? WHERE id=?',a.reason,stamp,old.id);
          run('DELETE FROM point_alert_reads WHERE alert_id=?',old.id);
        }else run('INSERT INTO point_alerts VALUES (?,?,?,?,?,?,?,?,?,?,NULL)',randomUUID(),c,u,a.key,a.code,a.anchor_id,a.anchor_at,a.local_day,a.reason,stamp);
      }
      for(const a of existing)if(!a.resolved_at&&!keys.has(a.alert_key))run('UPDATE point_alerts SET resolved_at=? WHERE id=?',stamp,a.id);
    }
    return skipped;
  }
  function calendarAccess(c,u,target,write=false){
    const actor=member(c,u,write);
    if(actor.status==='convidado'||(actor.role==='rh'&&actor.status!=='ativo'))fail(403,'Calendário indisponível.');
    const admin=actor.role==='rh';
    if(!admin&&target&&target!==u)fail(403,'Somente seu próprio calendário está disponível.');
    const worker=member(c,admin?uid(target??''):u,false,'motorista');
    if(worker.status==='convidado'||(write&&worker.status!=='ativo'))fail(403,'Vínculo não ativo.');
    return {admin,worker};
  }
  function calendarMarks(c,u,period){
    const pd="strftime('%Y-%m-%d',p.captured_at,printf('%+d minutes',p.offset_minutes))";
    const ad="strftime('%Y-%m-%d',a.effective_at,printf('%+d minutes',a.offset_minutes))";
    const marks=all(`SELECT p.event_id AS id,p.event_type,p.captured_at AS at,p.offset_minutes,${pd} AS local_day,'original' AS source,p.clock_status
      FROM punches p WHERE p.company_id=? AND p.uid=? AND ${pd} BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM punch_adjustments a WHERE a.company_id=p.company_id AND a.uid=p.uid AND a.original_event_id=p.event_id)
      UNION ALL
      SELECT a.id,a.event_type,a.effective_at,a.offset_minutes,${ad},'ajuste',NULL
      FROM punch_adjustments a WHERE a.company_id=? AND a.uid=? AND ${ad} BETWEEN ? AND ?
      ORDER BY at,id LIMIT 5001`,c,u,period.from,period.to,c,u,period.from,period.to);
    if(marks.length>5000)fail(413,'Volume de marcações acima do limite mensal.');
    return marks;
  }
  return {
    close: () => db.close(), provision, assignRh, revokeRh, setServiceMode,
    monthlyReport(c,u,month){return tx(()=>{
      member(c,u,true,'rh');
      let period;try{period=monthPeriod(month);}catch{fail(400,'Informe um mês válido.');}
      const workers=all("SELECT * FROM members WHERE company_id=? AND role='motorista' AND status!='convidado' ORDER BY uid LIMIT 501",c);
      if(workers.length>500)fail(413,'Relatório acima de 500 colaboradores; use espelhos individuais.');
      let markCount=0;
      const rows=[];
      for(const raw of workers){
        const worker=info(raw),marks=calendarMarks(c,worker.uid,period);markCount+=marks.length;
        if(markCount>30000)fail(413,'Volume mensal muito alto; use espelhos individuais.');
        const offs=all('SELECT day,status FROM calendar_days_off WHERE company_id=? AND uid=? AND day BETWEEN ? AND ?',c,worker.uid,period.from,period.to);
        const alerts=all('SELECT local_day FROM point_alerts WHERE company_id=? AND uid=? AND resolved_at IS NULL AND local_day BETWEEN ? AND ?',c,worker.uid,period.from,period.to);
        const data=summarizeCalendar(period,marks,offs,alerts);
        rows.push({worker:{name:worker.profile.name,registration:worker.profile.registration,status:worker.status},totals:data.totals,days:data.days.map(({day,status,points,alert_count})=>({day,status,points,alert_count}))});
      }
      audit(c,u,'relatorio_mensal_consultado',c,{month,workers:rows.length,markCount});
      return {company:{id:c,name:company(c).name},period,workers:rows};
    });},
    calendar(c,u,{month,memberId}={}){
      return tx(()=>{
        const {admin,worker}=calendarAccess(c,u,memberId);
        let period;try{period=monthPeriod(month);}catch{fail(400,'Informe um mês válido.');}
        const target=worker.uid;
        const marks=calendarMarks(c,target,period);
        const offs=all('SELECT * FROM calendar_days_off WHERE company_id=? AND uid=? AND day BETWEEN ? AND ? ORDER BY day',c,target,period.from,period.to);
        const alerts=all('SELECT local_day FROM point_alerts WHERE company_id=? AND uid=? AND resolved_at IS NULL AND local_day BETWEEN ? AND ?',c,target,period.from,period.to);
        const data=summarizeCalendar(period,marks,offs,alerts);
        const pending=admin?all(`SELECT o.uid,o.day,o.version,m.profile FROM calendar_days_off o JOIN members m
          ON m.company_id=o.company_id AND m.uid=o.uid WHERE o.company_id=? AND o.status='pendente'
          AND o.day BETWEEN ? AND ? AND m.status='ativo' ORDER BY o.day,o.uid LIMIT 101`,c,period.from,period.to):[];
        const pending_count=admin?get(`SELECT COUNT(*) AS total FROM calendar_days_off o JOIN members m
          ON m.company_id=o.company_id AND m.uid=o.uid WHERE o.company_id=? AND o.status='pendente'
          AND o.day BETWEEN ? AND ? AND m.status='ativo'`,c,period.from,period.to).total:0;
        return {period,worker:{uid:target,name:worker.profile.name,status:worker.status},...data,pending_count,pending:pending.slice(0,100).map(({profile,...p})=>({...p,name:JSON.parse(profile).name}))};
      });
    },
    updateDayOff(c,u,body){
      return tx(()=>{
        onlyFields(body,['member_id','day','action','note','version']);
        const {admin,worker}=calendarAccess(c,u,body.member_id,true);
        const target=worker.uid,day=body.day,action=body.action;
        if(!validDay(day))fail(400,'Informe uma data válida.');
        if(!Number.isInteger(body.version)||body.version<0)fail(400,'Versão do registro inválida.');
        const note=text(body.note??'','Observação',500);
        const old=get('SELECT * FROM calendar_days_off WHERE company_id=? AND uid=? AND day=?',c,target,day);
        if((old?.version??0)!==body.version)fail(409,'O dia foi atualizado. Consulte novamente o calendário.');
        const previous=old?.status;
        // The legacy storage status 'confirmada' means recorded, not approved.
        // The driver decides the days off; RH may enter or correct the record on their behalf.
        let status;
        if(action==='registrar'&&previous!=='confirmada')status='confirmada';
        else if(action==='solicitar'&&!admin&&(!old||['recusada','cancelada'].includes(previous)))status='pendente';
        else if(action==='cancelar'&&['pendente','confirmada'].includes(previous)){
          if(admin&&!note)fail(400,'Informe o motivo da correção administrativa.');
          status='cancelada';
        }else fail(409,'Ação indisponível neste estado. Não existe aprovação ou recusa de folga pelo RH.');
        const timestamp=now(),newRequest=action==='solicitar'||(action==='registrar'&&previous!=='pendente');
        const row={company_id:c,uid:target,day,status,request_note:newRequest?note:(old?.request_note??''),decision_note:newRequest?'':note,requested_by:newRequest?u:old.requested_by,updated_by:u,created_at:newRequest?timestamp:old.created_at,updated_at:timestamp,version:body.version+1};
        run(`INSERT INTO calendar_days_off VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(company_id,uid,day)
          DO UPDATE SET status=excluded.status,request_note=excluded.request_note,decision_note=excluded.decision_note,requested_by=excluded.requested_by,updated_by=excluded.updated_by,created_at=excluded.created_at,updated_at=excluded.updated_at,version=excluded.version`,
          c,target,day,row.status,row.request_note,row.decision_note,row.requested_by,row.updated_by,row.created_at,row.updated_at,row.version);
        audit(c,u,status==='confirmada'?'folga_registrada':'folga_'+status,target,{day,previous:old??null,current:row,note,origin:admin?'rh':'motorista'});
        return row;
      });
    },
    scanAllAlerts(nowMs=Date.now()){
      for(const c of all('SELECT id FROM companies'))tx(()=>scanCompanyAlerts(c.id,nowMs));
    },
    pointAlerts(c,u,{resolved=false,nowMs=Date.now()}={}){
      return tx(()=>{
        member(c,u,true,'rh');
        const skipped=scanCompanyAlerts(c,nowMs);
        const rows=all(`SELECT a.*,m.profile,r.read_at FROM point_alerts a
          JOIN members m ON m.company_id=a.company_id AND m.uid=a.uid
          LEFT JOIN point_alert_reads r ON r.alert_id=a.id AND r.rh_uid=?
          WHERE a.company_id=? AND a.resolved_at IS ${resolved?'NOT ':''}NULL
          ORDER BY a.created_at DESC,a.id LIMIT 101`,u,c);
        const counts=get(`SELECT COUNT(*) AS open,SUM(CASE WHEN r.read_at IS NULL THEN 1 ELSE 0 END) AS unread
          FROM point_alerts a LEFT JOIN point_alert_reads r ON r.alert_id=a.id AND r.rh_uid=?
          WHERE a.company_id=? AND a.resolved_at IS NULL`,u,c);
        return {open:counts.open,unread:counts.unread??0,skipped,truncated:rows.length>100,alerts:rows.slice(0,100).map(({profile,...a})=>({...a,driver_name:JSON.parse(profile).name,registration:JSON.parse(profile).registration}))};
      });
    },
    readPointAlert(c,u,id){
      return tx(()=>{
        member(c,u,true,'rh');
        if(!get('SELECT id FROM point_alerts WHERE company_id=? AND id=?',c,id))fail(404,'Notificação indisponível.');
        run('INSERT OR IGNORE INTO point_alert_reads VALUES (?,?,?)',id,u,now());
        return {ok:true};
      });
    },
    listMemberships(u) {
      return all('SELECT m.company_id,m.role,m.status,m.accepted_at,m.ended_at,m.rh_kind,c.name,c.service_mode FROM members m JOIN companies c ON c.id=m.company_id WHERE m.uid=? ORDER BY c.name',u);
    },
    detail(c,u) {
      const m=member(c,u); const co=company(c);
      if(m.status !== 'ativo') return { company:{id:co.id,name:co.name}, member:m, corrections:m.status==='encerrado'?all('SELECT * FROM corrections WHERE company_id=? AND uid=? ORDER BY created_at DESC LIMIT 100',c,u):[] };
      const result={company:co, member:m, corrections:all('SELECT * FROM corrections WHERE company_id=? AND uid=? ORDER BY created_at DESC LIMIT 100',c,u)};
      if (m.role==='rh') {
        result.members=all('SELECT * FROM members WHERE company_id=? ORDER BY created_at DESC LIMIT 500',c).map(info);
        result.corrections=all('SELECT * FROM corrections WHERE company_id=? ORDER BY created_at DESC LIMIT 500',c);
        result.audit=all('SELECT * FROM audit WHERE company_id=? ORDER BY at DESC LIMIT 100',c);
      }
      return result;
    },
    recordPunch(c,u,body) { return tx(()=>{
      const m=member(c,u,false,'motorista');
      const payload=punchPayload(body);
      const existing=get('SELECT * FROM punches WHERE company_id=? AND uid=? AND event_id=?',c,u,payload.event_id);
      if(existing) {
        if(existing.event_type!==payload.event_type||existing.captured_at!==payload.captured_at||existing.offset_minutes!==payload.offset_minutes)fail(409,'Este identificador já está associado a uma marcação diferente.');
        // Lost acknowledgement can be recovered after termination, without allowing new entries.
        return existing;
      }
      if(m.status!=='ativo')fail(403,'Vínculo não ativo. Preserve a marcação local e contate o RH.');
      const received_at=now(), receipt_id=randomUUID();
      const clock_status=(Date.parse(payload.captured_at)>Date.parse(received_at)+120000 ||
        (m.accepted_at&&Date.parse(payload.captured_at)<Date.parse(m.accepted_at)))?'revisar':'normal';
      const p={company_id:c,uid:u,...payload,received_at,receipt_id,clock_status};
      p.digest=punchDigest(p);
      run('INSERT INTO punches (company_id,uid,event_id,event_type,captured_at,offset_minutes,received_at,receipt_id,clock_status,digest) VALUES (?,?,?,?,?,?,?,?,?,?)',p.company_id,p.uid,p.event_id,p.event_type,p.captured_at,p.offset_minutes,p.received_at,p.receipt_id,p.clock_status,p.digest);
      audit(c,u,'marcacao_recebida',p.receipt_id,{event_id:p.event_id,clock_status});
      return p;
    }); },
    listPunches(c,u,cursor) {
      const m=member(c,u);
      if(m.status==='convidado'||(m.role==='rh'&&m.status!=='ativo'))fail(403,'Histórico indisponível.');
      const tuple=cursorDecode(cursor), admin=m.role==='rh';
      const params=admin?[c]:[c,u];
      let sql='SELECT * FROM punches WHERE company_id=?'+(admin?'':' AND uid=?');
      if(tuple){sql+=' AND (received_at<? OR (received_at=? AND receipt_id<?))';params.push(tuple[0],tuple[0],tuple[1]);}
      const rows=all(sql+' ORDER BY received_at DESC,receipt_id DESC LIMIT 101',...params);
      const page=rows.slice(0,100);
      return {punches:page,next_cursor:rows.length>100?cursorEncode(page.at(-1)):null};
    },
    statement(c,u,{from,to,memberId}={}) { return tx(()=>{
      const m=member(c,u),period=reportPeriod(from,to);
      if(m.status==='convidado')fail(403,'Espelho indisponível.');
      const admin=m.role==='rh';
      if(admin&&m.status!=='ativo')fail(403,'Acesso não autorizado.');
      if(!admin&&memberId&&memberId!==u)fail(403,'Somente seu próprio espelho está disponível.');
      const target=admin?uid(memberId??''):u,worker=member(c,target,false,'motorista');
      if(worker.status==='convidado')fail(403,'Vínculo ainda não confirmado.');
      // Dates use the UTC offset saved with each mark, rather than the viewer's current timezone.
      const od="strftime('%Y-%m-%d',p.captured_at,printf('%+d minutes',p.offset_minutes))";
      const ad="strftime('%Y-%m-%d',a.effective_at,printf('%+d minutes',a.offset_minutes))";
      const originals=all(`SELECT p.*,a.id AS adjustment_id,${od} AS local_day
        FROM punches p LEFT JOIN punch_adjustments a ON a.company_id=p.company_id AND a.uid=p.uid AND a.original_event_id=p.event_id
        WHERE p.company_id=? AND p.uid=? AND ${od} BETWEEN ? AND ? ORDER BY p.captured_at,p.event_id LIMIT 5001`,c,target,period.from,period.to);
      const adjustments=all(`SELECT a.*,r.kind,r.reason,r.review_note,p.captured_at AS original_at,p.event_type AS original_type,p.offset_minutes AS original_offset_minutes,${ad} AS local_day,${od} AS original_local_day
        FROM punch_adjustments a JOIN corrections r ON r.id=a.correction_id
        LEFT JOIN punches p ON p.company_id=a.company_id AND p.uid=a.uid AND p.event_id=a.original_event_id
        WHERE a.company_id=? AND a.uid=? AND ((${ad} BETWEEN ? AND ?) OR (${od} BETWEEN ? AND ?))
        ORDER BY a.effective_at,a.id LIMIT 5001`,c,target,period.from,period.to,period.from,period.to);
      if(originals.length>5000||adjustments.length>5000)fail(413,'Período muito amplo para o volume de eventos. Reduza o intervalo.');
      const effective=[
        ...originals.filter(p=>!p.adjustment_id).map(p=>({source:'original',id:p.event_id,event_type:p.event_type,at:p.captured_at,offset_minutes:p.offset_minutes,local_day:p.local_day,receipt_id:p.receipt_id,clock_status:p.clock_status})),
        ...adjustments.filter(a=>a.local_day>=period.from&&a.local_day<=period.to).map(a=>({source:'ajuste',id:a.id,event_type:a.event_type,at:a.effective_at,offset_minutes:a.offset_minutes,local_day:a.local_day,original_event_id:a.original_event_id,correction_id:a.correction_id}))
      ].sort((a,b)=>a.local_day.localeCompare(b.local_day)||a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
      return {company:{id:c,name:company(c).name},worker:{uid:target,name:worker.profile.name,registration:worker.profile.registration,status:worker.status},period,originals,adjustments,effective};
    }); },
    invite(c,u,body) {
      member(c,u,true,'rh'); const target=uid(body.uid);
      // The legacy role input is ignored; invitations only ever create motorists.
      onlyFields(body,['uid','name','registration','cargo','admission','unit','vehicles','whatsapp','contact_email','role']);
      const profile=driverProfile(body);
      return tx(()=>{
        member(c,u,true,'rh');
        if(get('SELECT uid FROM members WHERE company_id=? AND uid=?',c,target)) fail(409,'Já existe vínculo ou histórico para esta conta.');
        run('INSERT INTO members (company_id,uid,role,status,profile,created_at,accepted_at,ended_at,rh_kind) VALUES (?,?,?,?,?,?,?,?,NULL)',c,target,'motorista','convidado',JSON.stringify(profile),now(),null,null);
        audit(c,u,'motorista_convidado',target);
        return {ok:true};
      });
    },
    updateDriver(c,u,body){return tx(()=>{
      member(c,u,true,'rh');
      onlyFields(body,['uid','name','registration','cargo','admission','unit','vehicles','whatsapp','contact_email']);
      const target=uid(body.uid),worker=member(c,target,false,'motorista');
      if(worker.status==='encerrado')fail(409,'Vínculo encerrado.');
      const next=driverProfile({...worker.profile,...body});
      const changed=Object.keys(next).filter(k=>(worker.profile[k]??'')!==next[k]);
      run('UPDATE members SET profile=? WHERE company_id=? AND uid=?',JSON.stringify(next),c,target);
      // Do not replicate personal contact numbers in the audit log.
      audit(c,u,'cadastro_motorista_atualizado',target,{fields:changed});
      return {ok:true};
    });},
    updateOwnContact(c,u,body){return tx(()=>{
      const worker=member(c,u,true,'motorista');
      onlyFields(body,['whatsapp','contact_email']);
      const profile={...worker.profile,whatsapp:whatsapp(body.whatsapp??worker.profile.whatsapp),contact_email:contactEmail(body.contact_email??worker.profile.contact_email)};
      run('UPDATE members SET profile=? WHERE company_id=? AND uid=?',JSON.stringify(profile),c,u);
      audit(c,u,'contato_motorista_atualizado',u,{fields:['whatsapp','contact_email']});
      return {ok:true};
    });},
    accept(c,u) { return tx(()=>{
      const m=member(c,u); if(m.status!=='convidado'||m.role!=='motorista') fail(409,'Não existe convite pendente.');
      run("UPDATE members SET status='ativo', accepted_at=? WHERE company_id=? AND uid=?",now(),c,u);
      audit(c,u,'vinculo_aceito',u); return {ok:true};
    }); },
    end(c,u,target) { target=uid(target); return tx(()=>{
      internalRh(c,u); const m=member(c,target);
      if(m.role!=='motorista'||m.status==='encerrado') fail(409,'Não é possível encerrar esse vínculo.');
      run("UPDATE members SET status='encerrado', ended_at=? WHERE company_id=? AND uid=?",now(),c,target);
      audit(c,u,'vinculo_encerrado',target); return {ok:true};
    }); },
    updateCompany(c,u,body) { return tx(()=>{
      internalRh(c,u);
      const profile={unit:text(body.unit??'','Unidade',120),rules:text(body.rules??'','Regras',4000),contacts:text(body.contacts??'','Contatos',2000),notices:text(body.notices??'','Comunicados',4000),documents:text(body.documents??'','Orientações',4000)};
      run('UPDATE companies SET profile=? WHERE id=?',JSON.stringify(profile),c);
      audit(c,u,'dados_empresa_atualizados',c); return {ok:true};
    }); },
    requestCorrection(c,u,b) { return tx(()=>{
      member(c,u,true,'motorista');
      onlyFields(b,['kind','event_type','original_event_id','requested_at','offset_minutes','reason']);
      const kind=text(b.kind,'Tipo de correção',20,true);
      if(!['incluir','corrigir'].includes(kind)||!correctionTypes.includes(b.event_type)) fail(400,'Tipo de solicitação inválido.');
      let original=null;
      if(kind==='corrigir'){
        if(typeof b.original_event_id!=='string'||!uuidPattern.test(b.original_event_id))fail(400,'Selecione a marcação original confirmada.');
        original=get('SELECT * FROM punches WHERE company_id=? AND uid=? AND event_id=?',c,u,b.original_event_id);
        if(!original)fail(404,'Marcação original não encontrada.');
        if(get("SELECT id FROM corrections WHERE company_id=? AND uid=? AND original_event_id=? AND status IN ('pendente','aprovada')",c,u,b.original_event_id))fail(409,'Já existe uma correção pendente ou aprovada para esta marcação.');
      }else if(b.original_event_id!==null&&b.original_event_id!==undefined&&b.original_event_id!=='')fail(400,'Inclusão não deve referenciar uma marcação existente.');
      const requested=requestedTime(b.requested_at), reason=text(b.reason,'Justificativa',1000,true);
      if(!Number.isInteger(b.offset_minutes)||Math.abs(b.offset_minutes)>840)fail(400,'Fuso horário inválido.');
      const id=randomUUID();
      run('INSERT INTO corrections (id,company_id,uid,kind,event_type,original_at,requested_at,reason,status,created_at,reviewed_at,reviewed_by,review_note,original_event_id,offset_minutes) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,c,u,kind,b.event_type,original?.captured_at??null,requested,reason,'pendente',now(),null,null,null,original?.event_id??null,b.offset_minutes);
      audit(c,u,'correcao_solicitada',id,{original_event_id:original?.event_id??null}); return {id};
    }); },
    review(c,u,id,b) { return tx(()=>{
      member(c,u,true,'rh');
      onlyFields(b,['decision','note']);
      const decision=b.decision; if(!['aprovada','recusada'].includes(decision)) fail(400,'Decisão inválida.');
      const note=text(b.note,'Parecer',1000,true);
      const r=get('SELECT * FROM corrections WHERE company_id=? AND id=?',c,id);
      if(!r) fail(404,'Solicitação não encontrada.');
      if(r.status!=='pendente') fail(409,'Solicitação já analisada.');
      const reviewed=now();let adjustment_id=null;
      if(decision==='aprovada'){
        if(!Number.isInteger(r.offset_minutes)||(r.kind==='corrigir'&&!r.original_event_id))fail(409,'Solicitação antiga sem referência verificável. Recuse e solicite novo registro.');
        if(r.original_event_id&&get('SELECT id FROM punch_adjustments WHERE company_id=? AND uid=? AND original_event_id=?',c,r.uid,r.original_event_id))fail(409,'A marcação já tem um ajuste aprovado.');
        adjustment_id=randomUUID();
        run('INSERT INTO punch_adjustments (id,correction_id,company_id,uid,original_event_id,event_type,effective_at,offset_minutes,approved_at,reviewed_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
          adjustment_id,id,c,r.uid,r.original_event_id,r.event_type,r.requested_at,r.offset_minutes,reviewed,u);
      }
      run('UPDATE corrections SET status=?, reviewed_at=?, reviewed_by=?, review_note=? WHERE company_id=? AND id=?',decision,reviewed,u,note,c,id);
      audit(c,u,'correcao_'+decision,id,{adjustment_id,original_event_id:r.original_event_id}); return {ok:true,adjustment_id};
    }); }
  };
}
