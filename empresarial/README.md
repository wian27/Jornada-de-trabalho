# Jornada na Estrada Empresarial — fases 1, 2 e 3: Minha Empresa, marcações e painel de ponto

Módulo independente de validação. A empresa utiliza um painel de ponto, não o monitoramento pessoal do motorista. O Jornada na Estrada pessoal permanece exclusivo do motorista, inclusive quando não existe vínculo empresarial. Não altera os cronômetros, APK, site pessoal, regras do Firestore ou banco de dados existente. A autenticação reaproveita as contas Firebase, mas os dados empresariais ficam num banco SQLite separado para o piloto.

## Regra de arquitetura — separação de informações

- **Motorista:** GPS e coordenadas, velocidade, cronômetros pessoais, deslocamentos, detecção de movimento, alertas, previsões e histórico pessoal continuam no ambiente privado. A detecção pode sugerir uma marcação ao condutor; não cria ponto empresarial automaticamente.
- **Empresa:** o painel web disponibiliza apenas vínculos/cadastro funcional necessários, marcações manuais e confirmações, solicitações, decisões, espelhos e documentos do ponto. Nenhum dado de telemetria, GPS, velocidade, deslocamento, cronômetro ou alerta pessoal será enviado à transportadora. O rastreamento do veículo, se existente, fica fora deste projeto.
- O servidor empresarial usa banco separado, reutilizando somente a identidade da conta. Não consulta o Firestore pessoal. A API de marcação e de ajustes rejeita campos desconhecidos, incluindo localização e dados de telemetria. Não criar integração empresarial com GPS Caminhoneiro Seguro ou com registros pessoais.

## Implementado

- Identificação da conta, lista e seleção de vínculos.
- RH provisionado por operador autorizado (CLI local), convite destinado a um UID específico e aceite explícito pelo motorista.
- Cadastro funcional, matrícula, admissão, cargo, unidade e descrição dos veículos no convite.
- Informações corporativas: regras, contatos, comunicados e orientações documentais, editáveis pelo RH.
- Solicitação de inclusão/correção de marcação, justificativa, parecer e acompanhamento de status. A aprovação gera um ajuste separado no espelho técnico, implementado na fase 3; nunca modifica o evento original e não constitui ponto oficial.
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

## Fase 2 — registro e sincronização em homologação

- O motorista escolhe o evento e registra com o horário UTC do dispositivo e o deslocamento local. Nenhuma marcação automática e nenhuma restrição pela sequência de eventos: casos irregulares podem ser analisados pelo RH.
- A fila IndexedDB grava a marcação em transação antes de declarar sucesso. O app solicita persistência do navegador quando disponível, sem garantir concessão. Estados: salva no aparelho/pendente, falha preservada, confirmada pelo servidor.
- Cada marcação possui UUID único no contexto da empresa e conta. O servidor valida o vínculo, mantém o horário original, associa horário de recebimento e um UUID de recibo técnico. Repetição idêntica devolve o mesmo recibo; conteúdo diferente com mesmo ID é recusado.
- O banco preserva a marcação original (API não altera e gatilhos impedem UPDATE/DELETE comuns). SHA-256 detecta alterações no conjunto de dados do recibo, mas não equivale a assinatura digital e não prova por si só a hora real. Divergências de relógio (futuro acima de 2 min ou antes do aceite) recebem indicação de revisão. Recebimento tardio não substitui horário capturado.
- Reenvio na reconexão, na abertura de sessão, no retorno ao primeiro plano, a cada 30 segundos enquanto ativo e por botão manual. Falhas temporárias usam atraso progressivo; rejeições explícitas são preservadas para análise, com reenvio manual possível. Confirmação exige resposta coerente com todos os dados do evento.
- O motorista consulta histórico próprio e exporta registros locais ou recibos técnicos em TXT. RH consulta os registros da sua empresa, inclusive de vínculos encerrados; o motorista desligado pode consultar os próprios registros e receber novamente um recibo já existente, mas novos eventos são recusados.
- O service worker armazena somente a interface, não tokens, informações de empresa nem respostas privadas. O registro offline está disponível enquanto a sessão e o vínculo previamente consultado estiverem abertos. Após fechar/recarregar sem rede, é necessário reconectar e entrar novamente para capturar novos pontos; as marcações pendentes continuam no IndexedDB. Não há sincronização garantida com aplicativo fechado. Limpar o armazenamento, desinstalar o app ou o descarte de dados pelo navegador pode apagar pontos locais ainda não recebidos. Antes do piloto real, implementar sessão offline protegida e fila nativa Android com armazenamento seguro.
- O arquivo local do navegador não é criptografado pela aplicação; não utilizar em aparelho compartilhado ou produção antes da revisão de segurança e da política de retenção.
- Recibo técnico TXT de homologação não substitui comprovante legal em PDF assinado; não é registrador eletrônico de ponto oficial.

Os testes da fase 2 simulam falta de confirmação após commit, reenvio idempotente, resposta inválida, isolamento de tenant, falhas permanentes, paginação, reabertura do banco e preservação de eventos. A lógica da fila é testada por adaptador em memória; a persistência IndexedDB real, o service worker e o fluxo de interface precisam ser validados no navegador/Android. O smoke de navegador inclui cenário offline, reabertura, relogin e recuperação de marcação.

## Fase 3 — painel de ponto e espelho técnico

- RH seleciona colaborador e datas locais (até 62 dias); motorista consulta apenas o próprio vínculo, mesmo depois de encerrado. A apresentação usa o deslocamento UTC original salvo em cada evento, sem substituir por fuso atual do visualizador.
- Espelho mostra as marcações consideradas e mantém, em seções auditáveis, todos os originais do período e ajustes relacionados. Exportação CSV identifica as camadas ORIGINAL, AJUSTE e APURADO, IDs, horário UTC/deslocamento, motivo, responsável e parecer do RH; há proteção contra fórmulas injetadas em campos textuais.
- Correção exige identificador de marcação original da mesma empresa e da mesma conta. A marcação original não é reescrita; a aprovação cria registro separado, com trilha e vínculo. Inclusão de ponto esquecido gera ajuste sem original. Recusa não altera o espelho. Uma marcação aceita apenas um ajuste aprovado nesta etapa; nova revisão de ajuste já aprovado é funcionalidade futura.
- O espelho trata um ajuste que muda a data local: mostra o original preservado no dia anterior e o horário considerado no novo dia. Nenhuma estimativa de horas, direção, folha de pagamento ou cálculo de direitos é feita nesta fase.
- A migração adiciona campos novos sem apagar registros antigos. Solicitações históricas sem referência/fuso verificáveis não são aplicadas automaticamente; o RH deve recusar e solicitar novo pedido quando pendente.
- Os testes incluem isolamento por empresa e colaborador, rejeição de GPS na API, datas locais, inclusão, correção/recusa, migração e imutabilidade dos ajustes, exportação CSV. A UI foi preparada, mas ainda precisa de homologação em navegador e Android.

## Próximas etapas antes de uso real

- Validação de login contra um ambiente Firebase de teste, teste visual e avaliação mobile.
- Hospedagem de homologação HTTPS, configuração de segurança, rate limiting, backup/recuperação, retenção/LGPD, tratamento de incidentes e integração de exclusão/encerramento de conta.
- Administração de empresas e RH por master auditado; atualização funcional, recontratação e gestão de veículos com cadastro próprio.
- Documentos PDF e comprovantes oficiais assinados, anexos e notificações de ponto; classificação e requisitos técnicos/trabalhistas a validar.
- Fluxo explícito de resolução de pontos rejeitados, nova revisão de ajuste já aprovado, e validação trabalhista e de segurança antes de operar como ponto oficial. Cronômetros e alertas preventivos de direção evoluem apenas no aplicativo pessoal do motorista.
- Integração opcional com RH do WS Gestão ERP, somente para vínculos e registros de ponto autorizados. Nenhuma integração de telemetria com o painel empresarial.

Esta fase não é um registrador eletrônico de ponto homologado, não gera folha de pagamento e ainda não integra o fluxo de GPS pessoal. Não implantar em produção sem validação das etapas acima.
