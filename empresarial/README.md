# Jornada na Estrada Empresarial — fases 1 a 8: Minha Empresa, marcações, atendimento assistido e relatórios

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

Node.js 24+. Instale as dependências locais com `npm install` (pdf-lib e nodemailer). A API pública Firebase já usada no projeto pode ser lida do arquivo de configuração pessoal, ou fornecida por variáveis FIREBASE_API_KEY e FIREBASE_PROJECT_ID. Não é necessária chave privada de serviço para a verificação de conta. Não use credenciais ou usuários reais em testes automatizados.

```sh
cd empresarial
npm install
npm test
npm run provision -- CODIGO-TESTE "Transportadora de teste" UID_DO_RH
npm start
```

O UID do RH deve ser previamente confirmado pelo operador autorizado com a pessoa que administra a empresa. A página é servida em http://127.0.0.1:8080 por padrão. O motorista entra com uma conta existente e informa seu identificador ao RH, que cria o convite. A sessão é em memória, sem armazenamento de senha ou refresh token. Reentrada será necessária após recarregar ou expirar o token. A criação de empresa e de primeiro RH é deliberadamente reservada à CLI confiável ou ao Master autorizado pelo servidor.

O comando npm start carrega o arquivo privado .env local, se existir (ignorado no Git); variáveis já definidas no ambiente do servidor prevalecem. A variável EMPRESA_DB define um arquivo de banco separado. HOST e PORT controlam a escuta; não exponha diretamente por HTTP público. Para implantação, use HTTPS com proxy, armazenamento persistente, controle de acesso ao host, retenção, backups, limites de acesso e revisão de segurança.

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

## Fase 4 — notificações de possíveis irregularidades e lembretes pessoais

- A central do RH analisa exclusivamente as marcações empresariais sincronizadas e os ajustes aprovados; identifica início/fim de jornada ou pausa aparentemente ausentes, inclusive sequências que atravessam a meia-noite. Não gera pontos, não classifica infrações legais e não efetua desconto nem decisão automática de RH.
- Margem inicial de 30 minutos após o recebimento da evidência, para sincronização e envio fora de ordem. Uma jornada sem encerramento por 18 horas (mais margem) recebe aviso de conferência; esse parâmetro conservador é uma heurística operacional do piloto, não um limite legal. Ainda não há escala oficial configurada, portanto não se identifica um dia inteiro sem pontos, nem a ausência de um par inteiro de intervalo sem outra evidência.
- Análise a cada cinco minutos no processo do servidor, e ao consultar a central; a página do RH atualiza a cada minuto enquanto visível. Alertas persistem no SQLite, são deduplicados por colaborador/empresa/evidência, têm leitura individual por RH, resolvem quando a incoerência desaparece (ponto tardio ou ajuste aprovado) e voltam a ficar não lidos se reaparecerem. Lido não significa regularizado. Escopo exclusivo RH ativo da própria empresa. O piloto analisa histórico completo com limite de 20.000 eventos por colaborador; se excedido, sinaliza análise incompleta e não resolve alertas com dados truncados. A lista mostra até 100 por categoria; não há push, e-mail ou WhatsApp nesta versão do painel.
- Motorista pode cadastrar até 30 lembretes recorrentes por vínculo neste aparelho, selecionando tipo de marcação, horário, dias da semana e antecedência (0, 5, 10, 15, 30 ou 60 minutos). Pode pausar, reativar e excluir. Horários seguem o relógio/fuso local atual do aparelho. A programação e o controle de disparos ficam no armazenamento local por conta e empresa: não são enviados nem disponibilizados ao RH. Lembrete não cria ponto, não confirma que houve esquecimento e não monitora GPS.
- Lembretes web são verificados a cada 15 segundos com tolerância de cinco minutos para disparo, enquanto a sessão e a página do vínculo estão em execução, inclusive sem rede. Há aviso interno e, se permitido e disponível, notificação via service worker. Não são alarmes de sistema agendados: fechar a página, encerrar sessão, trocar de vínculo, suspensão do navegador/Android ou apagar dados pode impedir avisos. Alarme nativo em segundo plano com permissões e teste real é a próxima etapa para entrega com app fechado. Notificações do RH e lembretes do motorista não se comunicam.
- Testes automatizados cobrem sequência, tolerância, meia-noite, isolamento, leitura, regularização por sincronização/ajuste, recorrência, antecedência entre dias, pausa, armazenamento e deduplicação de lembretes. Ainda não se validou interface, permissão real do navegador ou entrega em Android.

## Fase 5 — calendário mensal de jornada e folgas

- RH escolhe um colaborador vinculado e o mês; motorista consulta o calendário do próprio vínculo; ambos podem navegar entre meses e tocar numa data para conferir pontos e estado da folga. A leitura histórica continua disponível após encerramento de vínculo, sem novas alterações. O calendário consulta o servidor; pontos pendentes locais não são considerados até confirmação.
- Grade de segunda a domingo, com totais mensais de dias trabalhados e folgas registradas acima e legenda compacta abaixo. Verde = data com ponto recebido no espelho (original vigente ou ajuste aprovado); azul = folga registrada sem pontos; amarelo = pedido de lançamento sem pontos; vermelho = folga registrada em conflito com pontos; cinza = nenhum desses registros. Um indicador adicional mostra pontos a conferir quando há alertas ou divergência de relógio. Folgas futuras registradas aparecem como programadas, também no subtotal. Dias sem dados não são considerados faltas nem folgas por padrão.
- A contagem de trabalho utiliza datas civis distintas segundo o deslocamento UTC de cada marcação, não quantidade de pontos nem jornada de 24h. Inclui datas com divergência/registro que requer conferência, sem certificação de horas efetivamente trabalhadas. Não infere trabalho em dia sem registro (inclusive jornada contínua atravessando uma data sem pontos), escala 5x2, feriados, direitos, descanso mínimo ou descontos.
- Motorista determina as próprias folgas: lança diretamente sem aprovação ou pede ao RH que faça o lançamento administrativo. RH lança pela pessoa, sem opção de aprovar ou recusar folgas; pode corrigir/cancelar registros ou pedidos com motivo obrigatório. Motorista também pode cancelar seus registros e pedidos, inclusive lançados pelo RH, ou concluir um pedido por conta própria. A lista mensal do RH reúne pedidos de lançamento pendentes da própria empresa. Observações, origem do lançamento e correções ficam na trilha de auditoria; controle de versão evita a perda de decisões simultâneas. Folga nunca impede, altera ou apaga pontos; se um ponto chegar após a folga, o conflito é destacado e não conta como folga no total.
- API isolada por empresa e vínculo, com datas, validação de perfis, lista de pontos efetivos e migração aditiva. Não recebe GPS, cronômetros pessoais ou outros dados de rastreamento. Após sincronização de pontos, calendário do motorista tenta atualizar se não há observação em edição; há botão Atualizar para os dois perfis.
- Testes automatizados incluem 5 dias trabalhados/2 folgas, mês bissexto, contagem única por dia, ajuste que muda data local, conflito por sincronização tardia, lançamento direto pelo motorista, pedidos ao RH, ausência de aprovação e recusa, concorrência de versões, separação de empresas, vínculo encerrado e auditoria. A interface responsiva foi implementada mas o executável Chromium não estava disponível neste ambiente; validação real no Android/navegador continua pendente.

## Fase 6 — definição das folgas pelo motorista

A folga não é pedido de autorização: registro direto pelo motorista já entra na contagem dos dois calendários. O pedido opcional ao RH é exclusivamente uma tarefa administrativa de lançamento, em amarelo até ser registrado pelo RH ou pelo próprio motorista. Status internos legados são preservados no banco (`confirmada` significa registrado; registros antigos recusados não são alterados); ações de aprovação e recusa foram removidas da API e da interface. O RH não decide a folga: correções administrativas requerem motivo e ficam auditadas. A proteção de marcações e a indicação de divergência permanecem.

## Fase 7 — cadastro funcional e atendimento assistido WS

- Cadastro do motorista inclui nome completo, matrícula, cargo, admissão, unidade, veículos, WhatsApp com DDD/código internacional e e-mail de contato. Contatos são opcionais para não invalidar cadastros anteriores. Telefone é normalizado para formato internacional (sem "+" assume número nacional brasileiro com DDD), mas a titularidade do número/conta WhatsApp ainda não é verificada. Motorista vê e atualiza seus próprios contatos; RH autorizado consulta e edita dados funcionais do vínculo ativo ou convidado. Cadastro de motorista nunca concede função administrativa. Auditoria de atualização registra os campos alterados, sem replicar os valores de contato.
- Botão Abrir WhatsApp utiliza o número apenas ao clicar, abre conversa externa sem texto pré-preenchido e não envia mensagem automaticamente. E-mails aqui são de contato, não de autenticação. Não são coletados CPF, documentos digitalizados, dados bancários ou outros dados que ainda não foram definidos como necessários. Não usar contatos para marketing ou compartilhamento com outras empresas.
- Modalidades por empresa: **gestão própria**, com RH interno; **atendimento assistido WS**, que permite autorizar contas individuais da equipe WS para operacionalizar os pontos, solicitar/acompanhar ajustes, folgas, contatos/cadastro dos motoristas e relatórios. Um operador pode atender mais de um cliente, sempre com um vínculo explícito por empresa. Pode convidar motorista e atualizar seu cadastro no escopo contratado; não pode conceder acessos administrativos, alterar a modalidade, mudar as regras da empresa ou encerrar vínculo de motorista (ações de governança permanecem com RH interno/operador autorizado). Se atendimento assistido tiver apenas operador WS, a empresa poderá autorizar posteriormente um RH interno para as funções de governança. Nenhuma integração com rastreador, ERP ou dados pessoais é necessária.
- Provisionamento, concessão, revogação e troca de modalidade existem na CLI de operador confiável do servidor e, a partir da fase 8, no painel Master autenticado. Devem ser usados após confirmar a identidade da conta e a autorização da empresa (referência registrada em auditoria). Os endpoints Master exigem autenticação e UID explicitamente autorizado no servidor. Revogar um vínculo corta imediatamente o acesso às operações RH daquele cliente, preserva o histórico e não afeta outros clientes. Encerrar a modalidade assistida revoga todos os operadores WS ativos naquela empresa em uma transação. Vincular conta de motorista como RH da mesma empresa ou trocar sua função pelo cadastro é proibido. O operador local da CLI é confiado e pode provisionar acessos independentemente do painel.
- Exemplos de comandos de homologação (placeholders fictícios; executar apenas no banco correto):
  ```sh
  npm run provision -- EMP-TESTE "Empresa de teste" UID_WS assistido ws UID_OPERADOR "Referencia do contrato"
  npm run rh-access -- mode EMP-TESTE assistido UID_OPERADOR "Referencia da autorizacao"
  npm run rh-access -- assign EMP-TESTE UID_WS_2 ws UID_OPERADOR "Referencia da autorizacao" "Operador WS"
  npm run rh-access -- revoke EMP-TESTE UID_WS_2 UID_OPERADOR "Fim da autorizacao"
  npm run rh-access -- mode EMP-TESTE proprio UID_OPERADOR "Fim do atendimento assistido"
  ```
- Relatório mensal consolidado da empresa: download CSV para conferência e envio manual pelo operador, com resumo de dias com ponto, folgas, divergências, pedidos e pontos efetivos por dia (incluindo ajuste aprovado e fuso). O espelho individual continua incluindo originais e ajustes. O relatório não leva WhatsApp, e-mail de contato, localização ou dados de rastreamento; protege células de texto de fórmulas e registra a consulta na trilha. Não calcula folha, horas oficiais ou direitos. Inclui vínculos atuais e históricos com dados disponíveis; dias vazios não são classificados automaticamente como falta/folga. Limite do piloto: 500 colaboradores e 30 mil marcações efetivas por competência, sem exportar relatório parcial silenciosamente.
- A fase 8 adiciona PDF, destinatários autorizados, painel Master e programação de e-mail; envio por WhatsApp, contrato de prestação e responsabilidades, política de retenção/privacidade e comprovantes oficiais assinados continuam pendentes. Exportar não significa ter enviado. Testes exercitam isolamento, contatos, edição, autorização, revogação por cliente, migração e ausência de contatos no relatório. Interface e entrega precisam de homologação no navegador/Android.

## Fase 8 — gestão Master, relatório PDF e envio mensal autorizado

- Master autenticado é uma permissão independente, configurada pela lista de UIDs Firebase previamente verificados na variável `EMPRESA_MASTER_UIDS` (separados por vírgula). Sem essa configuração, ninguém recebe o papel Master. O painel permite criar empresas, selecionar modalidade, atribuir e revogar operadores WS e RH internos, com referência da autorização e trilha de auditoria. Um operador WS só vê empresas às quais está vinculado. O Master não recebe acesso aos pontos ou relatórios dos motoristas pelo simples papel Master: é necessário vínculo RH explícito. Não conceder permissões por e-mail, nome ou campo editável do usuário.
- PDF mensal consolidado: download por RH interno ou operador WS com vínculo ativo, no mesmo escopo do CSV. Inclui resumo, dias com pontos e folgas, divergências, solicitações e marcações efetivas, com horários locais e indicações de ajustes. O relatório é paginado e não inclui WhatsApp, e-mail pessoal, GPS, velocidade ou cronômetros. A fonte PDF suporta os acentos do português; outros caracteres não suportados são exibidos como interrogação e o CSV preserva o texto original. É relatório técnico, não comprovante legal assinado nem folha de pagamento.
- RH interno ou Master cadastra até dez destinatários ativos por empresa, conferindo o endereço de e-mail em dois campos e registrando referência da autorização da empresa. A autorização deve ser confirmada fora da interface; digitar o e-mail duas vezes não comprova titularidade. Revogação e inclusão de destinatários pausam o programa, exigindo nova habilitação explícita. Operadores WS podem consultar a programação, mas não autorizam destinatários nem ativam disparos. Evite caixas compartilhadas não autorizadas.
- Envio mensal desativado por padrão. Sugestão inicial: dia 5, às 09:00 (America/Campo_Grande), editável (dia 1 a 28, horário e fuso). Envia competência do mês anterior, exclusivamente a destinatários ativos. Habilitação após o horário daquele mês inicia no mês seguinte; indisponibilidade temporária do servidor permite execução tardia dentro do mesmo mês, sem recuperação automática de meses anteriores. O processo confere a agenda a cada cinco minutos quando SMTP estiver habilitado; requer servidor ativo e banco persistente.
- Cada combinação de empresa, destinatário e competência tem controle persistente de envio, impedindo repetição automática após tentativa. A autorização é reconfirmada imediatamente antes do disparo; não é possível recolher e-mail já enviado. Histórico distingue aceito pelo SMTP (não garante entrega final), falha de preparação, resposta incerta, em processamento e cancelamento. Não há reenvio automático em situações inconclusivas; conferir manualmente antes de enviar novamente.
- Configuração do ambiente (placeholders de homologação, nunca versionar credenciais):
  ```sh
  EMPRESA_MASTER_UIDS=UID_FIREBASE_CONFIRMADO
  EMPRESA_REPORT_MAIL_ENABLED=0
  SMTP_HOST=smtp.exemplo.invalid
  SMTP_PORT=465
  SMTP_USER=CONTA_DE_TESTE
  SMTP_PASS=SEGREDO_DE_TESTE
  SMTP_FROM=relatorios@exemplo.invalid
  ```
  Somente habilite `EMPRESA_REPORT_MAIL_ENABLED=1` após configurar remetente autorizado, instalar as dependências e testar o SMTP em ambiente isolado. Porta 465 usa TLS direto; 587 exige STARTTLS. O SMTP deve aceitar a conta/remetente. A interface não habilita programa quando o transportador não foi configurado. Use cofre/variáveis de ambiente do provedor; não compartilhe senhas no Git. Anexo PDF tem limite de 8 MiB.
- Testes com identidades, destinatários e SMTP simulados cobrem isolamento Master/RH/operadores, habilitação, competência, fuso, concorrência, revogação antes do disparo, falha inconclusiva e mudança de modalidade. Não foi enviado e-mail real, nem habilitado Master ou SMTP em produção.

## Próximas etapas antes de uso real

- Validação de login contra um ambiente Firebase de teste, teste visual e avaliação mobile.
- Hospedagem de homologação HTTPS, configuração de segurança, rate limiting, backup/recuperação, retenção/LGPD, tratamento de incidentes e integração de exclusão/encerramento de conta.
- Homologação do painel Master com UID confirmado; recontratação e gestão de veículos com cadastro próprio.
- Validar o PDF técnico, configuração SMTP, privacidade e entrega real a destinatários de teste; comprovantes oficiais assinados, anexos, escala oficial, paginação da central e entrega nativa de lembretes ainda pendentes; classificação e requisitos técnicos/trabalhistas a validar.
- Fluxo explícito de resolução de pontos rejeitados, nova revisão de ajuste já aprovado, e validação trabalhista e de segurança antes de operar como ponto oficial. Cronômetros e alertas preventivos de direção evoluem apenas no aplicativo pessoal do motorista.
- Integração opcional com RH do WS Gestão ERP, somente para vínculos e registros de ponto autorizados. Nenhuma integração de telemetria com o painel empresarial.

Esta fase não é um registrador eletrônico de ponto homologado, não gera folha de pagamento e ainda não integra o fluxo de GPS pessoal. Não implantar em produção sem validação das etapas acima.
