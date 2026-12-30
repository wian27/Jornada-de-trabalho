import { AppError } from './store.mjs';
export function firebaseVerifier({firebaseApiKey, firebaseProjectId}, fetchFn=fetch) {
  if(!/^AIza[\w-]{20,}$/.test(firebaseApiKey??'') || !/^[a-z0-9-]+$/.test(firebaseProjectId??'')) throw new Error('Configure as credenciais públicas do projeto Firebase.');
  return async (token) => {
    let claims;
    try {
      if(typeof token!=='string'||token.length>8192||token.split('.').length!==3) throw Error();
      claims=JSON.parse(Buffer.from(token.split('.')[1],'base64url').toString('utf8'));
      const now=Math.floor(Date.now()/1000);
      if(claims.aud!==firebaseProjectId||claims.iss!=='https://securetoken.google.com/'+firebaseProjectId||!claims.sub||typeof claims.sub!=='string'||!Number.isFinite(claims.exp)||claims.exp<=now||!Number.isFinite(claims.iat)||claims.iat>now+30) throw Error();
    } catch { throw new AppError(401,'Sessão inválida ou expirada. Entre novamente.'); }
    // Claims alone are untrusted. Identity Toolkit must validate the token and return its own UID.
    let response;
    try {
      response=await fetchFn('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key='+encodeURIComponent(firebaseApiKey),{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({idToken:token}),signal:AbortSignal.timeout(8000),redirect:'error'
      });
    } catch { throw new AppError(503,'Não foi possível confirmar a sessão. Tente novamente.'); }
    if(response.status>=500||response.status===429) throw new AppError(503,'Serviço de autenticação temporariamente indisponível.');
    const result=await response.json().catch(()=>null);
    const user=result?.users?.[0];
    if(!response.ok||!user||user.disabled||user.localId!==claims.sub) throw new AppError(401,'Sessão inválida ou expirada. Entre novamente.');
    return {uid:user.localId,email:user.email??''};
  };
}
