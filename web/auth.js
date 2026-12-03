export function friendlyAuthError(error) {
  if (/invalid login credentials/i.test(error.message))
    return "E-mail ou senha incorretos.";
  if (/already registered/i.test(error.message))
    return "Já existe uma conta com este e-mail.";
  if (/email not confirmed/i.test(error.message))
    return "Confirme seu e-mail antes de entrar.";
  if (/rate limit/i.test(error.message))
    return "Muitas tentativas em pouco tempo. Aguarde antes de tentar novamente.";
  return error.message || "Não foi possível entrar. Tente novamente.";
}

export async function authenticate(form, values, deps) {
  const { authMode, supabase, setSession, go } = deps;
  const signup = authMode === "signup";
  const { data, error } = signup
    ? await supabase.auth.signUp({
        email: values.email,
        password: values.password,
        options: { data: { name: values.name } },
      })
    : await supabase.auth.signInWithPassword({
        email: values.email,
        password: values.password,
      });

  if (error) throw new Error(friendlyAuthError(error));

  if (!data.session) {
    const node = form.querySelector(".form-error");
    node.textContent = signup
      ? "Conta criada. Verifique seu e-mail para confirmar o cadastro antes de entrar."
      : "Sua sessão ainda não foi iniciada. Tente entrar novamente.";
    form.elements.password.value = "";
    return;
  }

  setSession(data.session);
  go("mapa");
}

export async function updateAccount(form, values, deps) {
  const { session, me, api, supabase, StaleRequest } = deps;
  const owner = session.user.id;
  const result = await api("/me", {
    method: "PATCH",
    body: { name: values.name },
  });

  if (session?.user.id !== owner) throw new StaleRequest();
  me.name = result.name || values.name;

  const success = form.querySelector(".form-success");
  success.textContent = "Nome salvo.";

  if (values.email !== session.user.email) {
    const { data, error } = await supabase.auth.updateUser({
      email: values.email,
    });
    if (session?.user.id !== owner) throw new StaleRequest();
    if (error) {
      throw new Error(
        `Nome salvo. Não foi possível atualizar o e-mail: ${friendlyAuthError(error)}`,
      );
    }
    success.textContent =
      data.user.email === values.email
        ? "Nome e e-mail salvos."
        : "Nome salvo. Confirme a alteração pelos links enviados ao e-mail; até lá, use o e-mail atual para entrar.";
    if (data.user.email === values.email) session.user.email = values.email;
  }

  document.querySelector(".account-summary h2").textContent = me.name;
}
