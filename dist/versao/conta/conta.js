import { client, getConfig } from "./account-api.js";
const $ = (id) => document.getElementById(id);
const txt = (id, value) => { $(id).textContent = value; };
const config = await getConfig().catch(() => null);
const hash = new URLSearchParams(location.hash.slice(1));
if (location.hash) history.replaceState(null, "", location.pathname + location.search);
if (!config) {
  txt("status", "A exclusão de conta estará disponível quando a versão com login for ativada.");
} else {
  const api = client(config);
  const recoveryToken = hash.get("type") === "recovery" ? hash.get("access_token") : null;
  const deleted = (id) => {
    localStorage.removeItem("jornada-cloud-v1:" + id);
    try {
      const session = JSON.parse(localStorage.getItem("jornada-auth-v1"));
      if (session?.user.id === id) localStorage.removeItem("jornada-auth-v1");
    } catch { /* No session to remove. */ }
  };

  if (recoveryToken) {
    txt("title", "Redefinir senha");
    txt("intro", "Escolha uma nova senha para entrar no Jornada na Estrada.");
    $("reset").hidden = false;
  } else {
    $("delete").hidden = false;
    $("toggleRecovery").hidden = false;
    if (hash.get("error")) txt("status", "O link expirou ou é inválido. Solicite outro link.");
    else if (hash.get("type") === "signup") txt("status", "E-mail confirmado. Volte ao app para entrar.");
  }

  function submit(name, action) {
    $(name).onsubmit = async (event) => {
      event.preventDefault();
      const button = $(name).querySelector("button");
      if (button.disabled) return;
      button.disabled = true;
      txt("status", "Aguarde…");
      try { await action(); }
      catch (error) { txt("status", error.message || "Não foi possível concluir."); }
      finally { button.disabled = false; }
    };
  }

  submit("delete", async () => {
    try {
      const reply = await api("/auth/v1/token?grant_type=password", { method: "POST",
        body: { email: $("email").value.trim(), password: $("password").value } });
      await api("/rest/v1/rpc/jornada_excluir_conta", { method: "POST", body: {}, token: reply.access_token });
      deleted(reply.user.id);
      $("delete").hidden = true;
      $("toggleRecovery").hidden = true;
      txt("status", "Conta e jornadas sincronizadas excluídas.");
    } finally { $("password").value = ""; }
  });

  submit("recover", async () => {
    await api("/auth/v1/recover?redirect_to=" + encodeURIComponent(config.accountUrl),
      { method: "POST", body: { email: $("recoverEmail").value.trim() } });
    txt("status", "Se houver uma conta, você receberá o link de recuperação por e-mail.");
  });

  submit("reset", async () => {
    try {
      await api("/auth/v1/user", { method: "PUT", token: recoveryToken, body: { password: $("newPassword").value } });
      await api("/auth/v1/logout?scope=local", { method: "POST", token: recoveryToken }).catch(() => {});
      $("reset").hidden = true;
      txt("status", "Senha atualizada. Volte ao aplicativo para entrar.");
    } finally { $("newPassword").value = ""; }
  });

  $("toggleRecovery").onclick = () => {
    $("recover").hidden = !$("recover").hidden;
    $("delete").hidden = !$("recover").hidden;
    txt("status", "");
  };
}
