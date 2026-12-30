# Jornada na Estrada Empresarial — fase 1: Minha Empresa

Módulo independente de validação. Não altera os cronômetros, APK, site pessoal, regras do Firestore ou banco de dados existente. A autenticação reaproveita as contas Firebase, mas os dados empresariais ficam num banco SQLite separado para o piloto.

## Implementado

- Identificação da conta, lista e seleção de vínculos.
- RH provisionado por operador autorizado (CLI local), convite destinado a um UID específico e aceite explícito pelo motorista.
- Cadastro funcional, matrícula, admissão, cargo, unidade e descrição dos veículos no convite.
- Informações corporativas: regras, contatos, comunicados e orientações documentais, editáveis pelo RH.
- Solicitação de inclusão/correção de marcação, justificativa, parecer e acompanhamento de status. Aprovar uma solicitação NÃO cria ou altera ponto oficial.
- Encerramento de vínculo impede novas solicitações e acesso ao conteúdo corporativo atual, mantém os dados funcionais e solicitações históricas.
- Trilha de ações no servidor. Não expõe operações para alterar ou apagar a trilha.
- Verificação da conta no Firebase via Identity Toolkit (confirmação remota do ID token, projeto e UID), autorização no servidor por empresa, usuário, função e estado do vínculo.
- Nenhum dado pessoal de teste real incluído no Git; arquivo do banco ignorado.

## Executar em ambiente local de desenvolvimento

Node.js 24+, sem dependências de runtime externas. A API pública Firebase já usada no projeto pode ser lida do arquivo de configuração pessoal, ou fornecida por variáveis FIREBASE_API_KEY e FIREBASE_PROJECT_ID. Não é necessária chave privada de serviço para a verificação de conta. Não use credenciais ou usuários reais em testes automatizados.

```sh
cd empresarial
npm test
npm run provision -- CODIGO-TESTE "Transportadora de teste" UID_DO_RH
npm start
```

O UID do RH deve ser previamente confirmado pelo operador autorizado com a pessoa que administra a empresa. A página é servida em http://127.0.0.1:8080 por padrão. O motorista entra com uma conta existente e informa seu identificador ao RH, que cria o convite. A sessão é em memória, sem armazenamento de senha ou refresh token. Reentrada será necessária após recarregar ou expirar o token. A criação de empresa e de primeiro RH é deliberadamente fora da interface pública.

A variável EMPRESA_DB define um arquivo de banco separado. HOST e PORT controlam a escuta; não exponha diretamente por HTTP público. Para implantação, use HTTPS com proxy, armazenamento persistente, controle de acesso ao host, retenção, backups, limites de acesso e revisão de segurança.

## Testes

`npm test`: testes HTTP com banco em memória e identidade simulada; cobre convite, consentimento, isolamento entre empresas, tentativa de elevação de privilégio, correção, decisão, preservação do horário original, encerramento e auditabilidade. Teste da integração de identidade com respostas simuladas verifica projeto, UID, rejeição e necessidade de consulta remota.

Teste opcional de interface: com Playwright e Chromium instalados, execute `node test/ui-smoke.mjs` (CHROMIUM_PATH opcional). Usa somente contas fictícias. Neste ambiente o Chromium não estava executável; a verificação de interface em navegador ainda deve ser realizada.

## Próximas etapas antes de uso real

- Validação de login contra um ambiente Firebase de teste, teste visual e avaliação mobile.
- Hospedagem de homologação HTTPS, configuração de segurança, rate limiting, backup/recuperação, retenção/LGPD, tratamento de incidentes e integração de exclusão/encerramento de conta.
- Administração de empresas e RH por master auditado; atualização funcional, recontratação e gestão de veículos com cadastro próprio.
- Documentos PDF, anexos, comprovantes, notificações, regras estruturadas e alertas.
- Motor de marcações e sincronização offline com confirmação/identificador idempotente do servidor, gestão de jornadas e auditoria de eventos originais e ajustes; validação trabalhista e de segurança antes de operar como ponto oficial.
- Integrações opcionais com GPS Caminhoneiro Seguro e WS Gestão ERP.

Esta fase não é um registrador eletrônico de ponto homologado, não gera folha de pagamento e ainda não integra o fluxo de GPS pessoal. Não implantar em produção sem validação das etapas acima.
