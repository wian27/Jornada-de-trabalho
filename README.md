# Jornada na Estrada

Aplicativo web progressivo para acompanhar a jornada do motorista pelo GPS do celular e consultar os períodos em movimento, parado e sem confirmação do GPS.

## Recursos

- Ponto manual (entrada, início do intervalo, retorno, saída) na versão com conta e no APK 0.7-test, mesmo sem confirmação do GPS. Os horários são registrados no aparelho e aparecem no histórico da jornada.
- A entrada manual não depende de movimento. O GPS pode ser ativado separadamente; ao encerrar uma jornada iniciada manualmente, o rastreamento também é encerrado para impedir nova entrada automática inadvertida.
- Tempo de trabalho informado sem GPS é separado de direção comprovada; intervalo manual sem confirmação do GPS não reinicia automaticamente o contador de segurança de direção. Use os botões somente com o veículo parado.

- Registro de movimento e paradas a partir da localização do aparelho.
- Quadro de períodos por ciclo de 24 horas e histórico com filtros por dia, semana, mês e ano.
- Pergunta após 5 minutos parado se a parada deve ser registrada como pausa ou trabalho; no Android, envia um aviso do sistema ao detectar a parada.
- Histórico local, com classificação das paradas como trabalho ou intervalo.
- Alertas de aproximação de 5h30 em movimento contínuo e de limite diário configurado.
- Limite de jornada configurável para 8, 10 ou 12 horas. A opção de 12 horas depende de autorização em acordo ou convenção coletiva.
- Cálculo de saída e retorno após o descanso informado.

## Estrutura

- `dist/`: arquivos estáticos do aplicativo e a versão web com conta em `dist/versao/`.
- `.openai/hosting.json`: identificação da publicação atual e diretório estático usado pelo site.

Na versão web com conta, o Firebase Authentication gerencia o login por e-mail e senha, e o Cloud Firestore sincroniza as jornadas. As regras do banco estão em `firestore.rules` e cada conta só pode acessar seus próprios registros. O monitoramento do GPS continua no aparelho; o app envia ao Firestore apenas horários, períodos e métricas, sem coordenadas.

## APK Android de teste

O módulo Android em `android/` empacota a interface de conta e usa um serviço nativo de localização em primeiro plano. O serviço conserva leituras GPS com horário local durante a tela apagada ou minimizada; a interface processa essas leituras para atualizar os períodos em movimento e parado. O APK debug é separado do app da Play Store e deve ser usado apenas para validar o funcionamento no aparelho.

Para usar GPS e notificações, publique o conteúdo em um endereço HTTPS. No celular, conceda permissão de localização e de notificações. O registro pelo navegador pode ser interrompido quando o sistema suspende o app; mantenha-o aberto durante o monitoramento.

Sem entrar em uma conta, o histórico fica no armazenamento local do navegador. Com uma conta, as jornadas encerradas sincronizam com o Firestore e também podem aguardar no aparelho quando não houver conexão. Os alertas são auxiliares, baseados nos dados recebidos pelo GPS, e não substituem o controle oficial de jornada, o diário de bordo ou a orientação da empresa e do acordo coletivo aplicável.

## Validação do ponto manual

Execute `node --test android/tests/journey-timers.test.cjs`. Os cenários incluem jornada sem GPS, integração posterior com a detecção automática, amostras atrasadas, reabertura, marcações duplicadas e preservação dos cronômetros de direção. A compilação de teste verifica também o código JavaScript empacotado. O ponto manual é um registro pessoal baseado no relógio do aparelho, não um sistema homologado de ponto eletrônico.

## Espelho de ponto (0.8-test)

- Na versão com conta e no APK, selecione o espelho diário ou mensal e a data de referência. As jornadas que atravessam a meia-noite são divididas pelos dias do calendário no fuso atual do aparelho (identificado no relatório). Os registros antigos não armazenam o fuso individual da marcação.
- O total de trabalho inclui a direção e o trabalho parado/informado. Intervalos, períodos sem confirmação, sobreposições e tempo entre jornadas ficam separados. O tempo entre jornadas não é prova de descanso, nem dias sem registros provam ausência. Jornadas em andamento são provisórias.
- O PDF A4 é gerado localmente, sem enviar o relatório a terceiros. No Android, o usuário escolhe o destino no seletor de arquivos; na web, é preparado para download. O histórico sincronizado é guardado separadamente por conta para consulta offline com limite de armazenamento; a cópia offline pode ser parcial e prioriza registros recentes. O histórico completo continua na conta sincronizada.
- Não há alterações nas regras do Firestore, nem assinatura digital, cálculo legal de extras ou homologação de ponto.
- Validação automatizada: `node --test android/tests/journey-timers.test.cjs android/tests/point-report.test.mjs`. O workflow verifica os módulos empacotados e compila o APK.
