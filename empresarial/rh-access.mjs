// Trusted host operator only. No public HTTP or browser access to these actions.
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {createStore} from './store.mjs';
import {defaultDb} from './server.mjs';
const [action,company,target,arg4,arg5,arg6,arg7]=process.argv.slice(2);
const valid=action==='assign'&&company&&target&&arg4&&arg5&&arg6||['revoke','mode'].includes(action)&&company&&target&&arg4&&arg5;
if(!valid){
  console.error('Uso: npm run rh-access -- assign EMPRESA UID empresa|ws UID_OPERADOR "REFERENCIA_AUTORIZACAO" ["Nome"]');
  console.error('     npm run rh-access -- revoke EMPRESA UID UID_OPERADOR "REFERENCIA"');
  console.error('     npm run rh-access -- mode EMPRESA proprio|assistido UID_OPERADOR "REFERENCIA"');
  process.exit(1);
}
process.umask(0o077);const file=defaultDb();mkdirSync(dirname(file),{recursive:true,mode:0o700});const store=createStore(file);
try{
  if(action==='assign')store.assignRh(company,target,{kind:arg4,actor:arg5,reference:arg6,name:arg7});
  else if(action==='revoke')store.revokeRh(company,target,{actor:arg4,reference:arg5});
  else store.setServiceMode(company,target,{actor:arg4,reference:arg5});
  console.log('Operação registrada:',action,company);
}catch(e){console.error(e.message);process.exitCode=1;}
finally{store.close();}
