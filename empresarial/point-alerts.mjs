// Only effective corporate punches are inputs. No schedule, telemetry or personal timers.
const HOUR=3600000;
export const ALERT_GRACE=30*60000;
export const OPEN_JOURNEY_LIMIT=18*HOUR;
export function analyzePointAlerts(events,{nowMs=Date.now(),graceMs=ALERT_GRACE,openLimitMs=OPEN_JOURNEY_LIMIT}={}){
  const result=new Map();
  const ordered=events.filter(e=>Date.parse(e.at)<=nowMs).sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
  let journey=null,pause=null;
  function warn(code,anchor,evidence,reason){
    const key=code+':'+anchor.id;
    const available=Math.max(Date.parse(anchor.available_at),Date.parse(evidence.available_at),Date.parse(evidence.at));
    result.set(key,{key,code,anchor_id:anchor.id,anchor_at:anchor.at,local_day:new Date(Date.parse(anchor.at)+anchor.offset_minutes*60000).toISOString().slice(0,10),reason,ready:nowMs>=available+graceMs});
  }
  const missingPauseEnd=(p,e)=>warn('sem_fim_'+p.kind,p.event,e,'Possível ausência do fim de '+(p.kind==='refeicao'?'refeição':'repouso')+'.');
  for(const e of ordered){
    const type=e.event_type;
    if(type==='outro')continue;
    if(type==='inicio_jornada'){
      if(journey){
        if(pause)missingPauseEnd(pause,e);
        warn('sem_fim_jornada',journey,e,'Novo início de jornada sem encerramento anterior registrado.');
      }
      journey=e;pause=null;continue;
    }
    if(!journey){
      warn('sem_inicio_jornada',e,e,'Marcação sem início de jornada identificado.');
      journey=e; // infer context to avoid repeating the same warning on every subsequent mark
    }
    if(type==='fim_jornada'){
      if(pause)missingPauseEnd(pause,e);
      journey=null;pause=null;continue;
    }
    const m=/^(inicio|fim)_(refeicao|repouso)$/.exec(type);
    if(!m)continue;
    const [,edge,kind]=m;
    if(edge==='inicio'){
      if(pause)missingPauseEnd(pause,e);
      pause={kind,event:e};
    }else if(pause?.kind===kind){
      pause=null;
    }else{
      if(pause){missingPauseEnd(pause,e);pause=null;}
      warn('sem_inicio_'+kind,e,e,'Possível ausência do início de '+(kind==='refeicao'?'refeição':'repouso')+'.');
    }
  }
  if(journey&&nowMs>=Date.parse(journey.at)+openLimitMs+graceMs){
    warn('sem_fim_jornada',journey,journey,'Jornada sem encerramento há pelo menos 18 horas. Conferir se há marcação pendente.');
  }
  return [...result.values()];
}
