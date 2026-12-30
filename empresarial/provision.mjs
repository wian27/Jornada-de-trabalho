import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createStore } from './store.mjs';
import { defaultDb } from './server.mjs';
const [code,name,adminUid]=process.argv.slice(2);
if(!code||!name||!adminUid){console.error('Uso: npm run provision -- CODIGO "Empresa" UID_DO_RH');process.exit(1);}
process.umask(0o077);
const file=defaultDb();mkdirSync(dirname(file),{recursive:true,mode:0o700});const store=createStore(file);
try{const c=store.provision(code,name,adminUid);console.log('Empresa criada:',c.id,c.name);}
finally{store.close();}
