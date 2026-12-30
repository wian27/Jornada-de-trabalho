// Offline outbox. The original payload is immutable; only delivery metadata is updated.
const VERSION=1, DB_NAME='jornada-empresarial-pontos-v1', STORE='punches';
const types=new Set(['inicio_jornada','inicio_refeicao','fim_refeicao','inicio_repouso','fim_repouso','fim_jornada','outro']);
const keyOf=(uid,company,event)=>[uid,company,event];

export function createDraft({uid,companyId,eventType,at=new Date(),id=crypto.randomUUID()}) {
  if(!uid||!companyId||!types.has(eventType)||!Number.isFinite(at.getTime()))throw Error('Não foi possível criar a marcação.');
  return {
    uid, company_id:companyId,
    payload:{event_id:id,event_type:eventType,captured_at:at.toISOString(),offset_minutes:-at.getTimezoneOffset()},
    event_id:id, status:'pendente', attempts:0, next_attempt:0, last_error:'', receipt:null
  };
}
let openPromise;
function database(){
  if(!openPromise)openPromise=new Promise((resolve,reject)=>{
    if(!globalThis.indexedDB)return reject(Error('Armazenamento offline indisponível.'));
    const request=indexedDB.open(DB_NAME,VERSION);
    request.onupgradeneeded=()=>{
      const db=request.result;
      if(!db.objectStoreNames.contains(STORE)){
        const store=db.createObjectStore(STORE,{keyPath:['uid','company_id','event_id']});
        store.createIndex('byUser','uid',{unique:false});
      }
    };
    request.onsuccess=()=>{
      const db=request.result;
      db.onversionchange=()=>{db.close();openPromise=undefined;};
      resolve(db);
    };
    request.onerror=()=>reject(request.error??Error('Não foi possível abrir o armazenamento.'));
    request.onblocked=()=>reject(Error('Feche outras abas do aplicativo e tente de novo.'));
  }).catch(e=>{openPromise=undefined;throw e;});
  return openPromise;
}
export function createIndexedQueue(){
  return {
    async add(row){
      const db=await database();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(STORE,'readwrite',{durability:'strict'});
        tx.oncomplete=()=>resolve(row);
        tx.onabort=()=>reject(tx.error??Error('Registro local não concluído.'));
        tx.objectStore(STORE).add(row);
      });
    },
    async list(uid){
      const db=await database();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(STORE,'readonly'), req=tx.objectStore(STORE).index('byUser').getAll(uid);
        tx.oncomplete=()=>resolve(req.result??[]);
        tx.onabort=()=>reject(tx.error??Error('Não foi possível ler os registros locais.'));
      });
    },
    async update(row,change){
      const db=await database();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(STORE,'readwrite',{durability:'strict'}), store=tx.objectStore(STORE);
        const req=store.get(keyOf(row.uid,row.company_id,row.event_id));
        let result;
        req.onsuccess=()=>{
          const current=req.result;
          if(!current||current.status==='confirmada'){result=current;return;}
          // Never let a late error overwrite an acknowledgement from another tab.
          result={...current,...change(current)};
          store.put(result);
        };
        tx.oncomplete=()=>resolve(result);
        tx.onabort=()=>reject(tx.error??Error('Não foi possível atualizar o estado da marcação.'));
      });
    }
  };
}

export async function capturePunch(queue,scope,eventType,at=new Date()) {
  const draft=createDraft({...scope,eventType,at});
  // Resolve only after IndexedDB commits. No network attempt precedes this write.
  await queue.add(draft);
  return draft;
}
export function validReceipt(row,receipt){
  const p=row.payload;
  return !!receipt&&receipt.company_id===row.company_id&&receipt.uid===row.uid&&receipt.event_id===p.event_id&&
    receipt.event_type===p.event_type&&receipt.captured_at===p.captured_at&&receipt.offset_minutes===p.offset_minutes&&
    typeof receipt.receipt_id==='string'&&/^[a-f0-9-]{36}$/.test(receipt.receipt_id)&&
    typeof receipt.received_at==='string'&&Number.isFinite(Date.parse(receipt.received_at))&&
    ['normal','revisar'].includes(receipt.clock_status)&&typeof receipt.digest==='string'&&/^[a-f0-9]{64}$/.test(receipt.digest);
}
export async function flushQueue({queue,uid,send,retryAll=false,now=Date.now,shouldContinue=()=>true,onChange=()=>{}}){
  const rows=(await queue.list(uid)).filter(r=>r.uid===uid&&r.status!=='confirmada')
    .sort((a,b)=>a.payload.captured_at.localeCompare(b.payload.captured_at)||a.event_id.localeCompare(b.event_id));
  for(const row of rows){
    if(!shouldContinue())break;
    if(!retryAll&&(row.blocked||row.next_attempt>now()))continue;
    let receipt, error;
    try{
      receipt=await send(row.company_id,row.payload);
      if(!validReceipt(row,receipt))throw Error('Resposta sem confirmação válida.');
    }catch(e){error=e;}
    if(!error){
      await queue.update(row,()=>({status:'confirmada',receipt,last_error:'',blocked:false,next_attempt:0}));
    }else{
      const status=error?.status;
      const blocked=[400,403,404,409,413,422].includes(status);
      const message=blocked?'Servidor não aceitou a marcação. Preserve o registro e procure o RH.':
        status===401?'Entre novamente para sincronizar.':'Sem confirmação do servidor. Nova tentativa automática.';
      await queue.update(row,current=>{
        const attempts=current.attempts+1;
        return {status:'falha',attempts,blocked,last_error:message,next_attempt:now()+Math.min(300000,5000*2**Math.min(attempts-1,6))};
      });
    }
    onChange(row);
    if(error&&![400,403,404,409,413,422].includes(error.status))break;
  }
}
