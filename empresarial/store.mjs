import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';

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
const correctionTypes = ['inicio_jornada','inicio_refeicao','fim_refeicao','inicio_repouso','fim_repouso','fim_jornada','outro'];

const punchTypes = new Set(correctionTypes);
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
function punchPayload(body) {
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

export function createStore(filename) {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS companies (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, profile TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS members (
      company_id TEXT NOT NULL REFERENCES companies(id), uid TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('rh','motorista')),
      status TEXT NOT NULL CHECK(status IN ('convidado','ativo','encerrado')),
      profile TEXT NOT NULL, created_at TEXT NOT NULL, accepted_at TEXT, ended_at TEXT,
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
    CREATE INDEX IF NOT EXISTS punches_company_received ON punches(company_id,received_at DESC,receipt_id DESC);
    CREATE INDEX IF NOT EXISTS punches_member_received ON punches(company_id,uid,received_at DESC,receipt_id DESC);
    CREATE TRIGGER IF NOT EXISTS punches_no_update BEFORE UPDATE ON punches
      BEGIN SELECT RAISE(ABORT,'Marcação original não pode ser alterada'); END;
    CREATE TRIGGER IF NOT EXISTS punches_no_delete BEFORE DELETE ON punches
      BEGIN SELECT RAISE(ABORT,'Marcação original não pode ser excluída'); END;
    CREATE INDEX IF NOT EXISTS members_uid ON members(uid);
    CREATE INDEX IF NOT EXISTS corrections_company ON corrections(company_id,created_at);
  `);
  const get = (sql,...args) => db.prepare(sql).get(...args);
  const all = (sql,...args) => db.prepare(sql).all(...args);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  function tx(fn) { db.exec('BEGIN IMMEDIATE'); try { const r=fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } }
  function audit(c,actor,action,target,detail={}) { run('INSERT INTO audit VALUES (?,?,?,?,?,?,?)',randomUUID(),c,actor,action,target,now(),JSON.stringify(detail)); }
  function member(c,u,active=false,role=null) {
    const m=get('SELECT * FROM members WHERE company_id=? AND uid=?',c,u);
    if (!m || (active && m.status !== 'ativo') || (role && m.role !== role)) fail(403,'Acesso não autorizado para esta empresa.');
    return info(m);
  }
  function company(c) { const r=get('SELECT * FROM companies WHERE id=?',c); if(!r) fail(404,'Empresa indisponível.'); return info(r); }
  function provision(c,name,admin) {
    c=code(c); name=text(name,'Nome da empresa',120,true); admin=uid(admin);
    return tx(() => {
      if(get('SELECT id FROM companies WHERE id=?',c)) fail(409,'Empresa já cadastrada.');
      run('INSERT INTO companies VALUES (?,?,?,?)',c,name,JSON.stringify({unit:'',rules:'',contacts:'',notices:'',documents:''}),now());
      run('INSERT INTO members VALUES (?,?,?,?,?,?,?,?)',c,admin,'rh','ativo',JSON.stringify({name:'Responsável de RH',registration:'',cargo:'RH',admission:'',unit:'',vehicles:''}),now(),now(),null);
      audit(c,admin,'empresa_provisionada',admin);
      return company(c);
    });
  }
  return {
    close: () => db.close(), provision,
    listMemberships(u) {
      return all('SELECT m.company_id,m.role,m.status,m.accepted_at,m.ended_at,c.name FROM members m JOIN companies c ON c.id=m.company_id WHERE m.uid=? ORDER BY c.name',u);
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
    invite(c,u,body) {
      member(c,u,true,'rh'); const target=uid(body.uid);
      const profile={name:text(body.name,'Nome',120,true),registration:text(body.registration??'','Matrícula',50),cargo:text(body.cargo??'Motorista','Cargo',100),admission:text(body.admission??'','Admissão',10),unit:text(body.unit??'','Unidade',120),vehicles:text(body.vehicles??'','Veículos',500)};
      if(profile.admission && !/^\d{4}-\d{2}-\d{2}$/.test(profile.admission)) fail(400,'Data de admissão inválida.');
      return tx(()=>{
        member(c,u,true,'rh');
        if(get('SELECT uid FROM members WHERE company_id=? AND uid=?',c,target)) fail(409,'Já existe vínculo ou histórico para esta conta.');
        run('INSERT INTO members VALUES (?,?,?,?,?,?,?,?)',c,target,'motorista','convidado',JSON.stringify(profile),now(),null,null);
        audit(c,u,'motorista_convidado',target);
        return {ok:true};
      });
    },
    accept(c,u) { return tx(()=>{
      const m=member(c,u); if(m.status!=='convidado'||m.role!=='motorista') fail(409,'Não existe convite pendente.');
      run("UPDATE members SET status='ativo', accepted_at=? WHERE company_id=? AND uid=?",now(),c,u);
      audit(c,u,'vinculo_aceito',u); return {ok:true};
    }); },
    end(c,u,target) { target=uid(target); return tx(()=>{
      member(c,u,true,'rh'); const m=member(c,target);
      if(m.role!=='motorista'||m.status==='encerrado') fail(409,'Não é possível encerrar esse vínculo.');
      run("UPDATE members SET status='encerrado', ended_at=? WHERE company_id=? AND uid=?",now(),c,target);
      audit(c,u,'vinculo_encerrado',target); return {ok:true};
    }); },
    updateCompany(c,u,body) { return tx(()=>{
      member(c,u,true,'rh');
      const profile={unit:text(body.unit??'','Unidade',120),rules:text(body.rules??'','Regras',4000),contacts:text(body.contacts??'','Contatos',2000),notices:text(body.notices??'','Comunicados',4000),documents:text(body.documents??'','Orientações',4000)};
      run('UPDATE companies SET profile=? WHERE id=?',JSON.stringify(profile),c);
      audit(c,u,'dados_empresa_atualizados',c); return {ok:true};
    }); },
    requestCorrection(c,u,b) { return tx(()=>{
      member(c,u,true,'motorista');
      const kind=text(b.kind,'Tipo de correção',20,true);
      if(!['incluir','corrigir'].includes(kind)||!correctionTypes.includes(b.event_type)) fail(400,'Tipo de solicitação inválido.');
      const date=(v, label)=>{
        const s=text(v,label,40,true);
        if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{3})?)?(Z|[+-]\d{2}:\d{2})$/.test(s)||!Number.isFinite(Date.parse(s))) fail(400,label+' inválido.');
        if(Date.parse(s)>Date.now()+60000) fail(400,label+' não pode estar no futuro.');
        return new Date(s).toISOString();
      };
      const original=kind==='corrigir'?date(b.original_at,'Horário original'):null;
      const requested=date(b.requested_at,'Horário solicitado'), reason=text(b.reason,'Justificativa',1000,true);
      const id=randomUUID();
      run('INSERT INTO corrections VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',id,c,u,kind,b.event_type,original,requested,reason,'pendente',now(),null,null,null);
      audit(c,u,'correcao_solicitada',id); return {id};
    }); },
    review(c,u,id,b) { return tx(()=>{
      member(c,u,true,'rh');
      const decision=b.decision; if(!['aprovada','recusada'].includes(decision)) fail(400,'Decisão inválida.');
      const note=text(b.note,'Parecer',1000,true);
      const r=get('SELECT * FROM corrections WHERE company_id=? AND id=?',c,id);
      if(!r) fail(404,'Solicitação não encontrada.');
      if(r.status!=='pendente') fail(409,'Solicitação já analisada.');
      run('UPDATE corrections SET status=?, reviewed_at=?, reviewed_by=?, review_note=? WHERE company_id=? AND id=?',decision,now(),u,note,c,id);
      audit(c,u,'correcao_'+decision,id); return {ok:true};
    }); }
  };
}
