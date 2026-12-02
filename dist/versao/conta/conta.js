import { deleteAccount, getConfig, resetPassword, signIn } from "../account-api.js";

const $ = (id) => document.getElementById(id);
const txt = (id, value) => { $(id).textContent = value; };
const config = await getConfig("../config.json").catch(() => null);

if (!config) {
  txt("status", "A conta ainda não está configurada. Tente novamente quando a versão conectada estiver disponível.");
} else {
  const deleted = (id) => {
    localStorage.removeItem("jornada-cloud-v1:" + id);
    try {
      const session = JSON.parse(localStorage.getItem("jornada-auth-v1"));
      if (session?.user.id === id) localStorage.removeItem("jornada-auth-v1");
    } catch { /* No session to remove. */ }
  };

  async function submit(name, action) {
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
    const email = $("email").value.trim();
    const reply = await signIn(config, email, $("password").value);
    await deleteAccount(config, reply.user.id, reply.access_token);
    deleted(reply.user.id);
    $("delete").hidden = true;
    $("toggleRecovery").hidden = true;
    txt("status", "Conta e jornadas sincronizadas excluídas.");
    $("password").value = "";
  });

  submit("recover", async () => {
    await resetPassword(config, $("recoverEmail").value.trim());
    txt("status", "Se houver uma conta, você receberá o link para redefinir a senha.");
  });

  $("toggleRecovery").onclick = () => {
    $("recover").hidden = !$("recover").hidden;
    $("delete").hidden = !$("recover").hidden;
    txt("status", "");
  };
}
