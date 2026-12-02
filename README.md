# Jornada na Estrada

Aplicativo web progressivo para acompanhar a jornada do motorista pelo GPS do celular e consultar os períodos em movimento, parado e sem confirmação do GPS.

## Recursos

- Registro de movimento e paradas a partir da localização do aparelho.
- Histórico local, com classificação das paradas como trabalho ou intervalo.
- Alertas de aproximação de 5h30 em movimento contínuo e de limite diário configurado.
- Limite de jornada configurável para 8, 10 ou 12 horas. A opção de 12 horas depende de autorização em acordo ou convenção coletiva.
- Cálculo de saída e retorno após o descanso informado.

## Estrutura

- `dist/`: arquivos estáticos do aplicativo e a versão web com conta em `dist/versao/`.
- `.openai/hosting.json`: identificação da publicação atual e diretório estático usado pelo site.

Na versão web com conta, o Firebase Authentication gerencia o login por e-mail e senha, e o Cloud Firestore sincroniza as jornadas. As regras do banco estão em `firestore.rules` e cada conta só pode acessar seus próprios registros. O monitoramento do GPS continua no aparelho; o app envia ao Firestore apenas horários, períodos e métricas, sem coordenadas.

Para usar GPS e notificações, publique o conteúdo em um endereço HTTPS. No celular, conceda permissão de localização e de notificações. O registro pelo navegador pode ser interrompido quando o sistema suspende o app; mantenha-o aberto durante o monitoramento.

Sem entrar em uma conta, o histórico fica no armazenamento local do navegador. Com uma conta, as jornadas encerradas sincronizam com o Firestore e também podem aguardar no aparelho quando não houver conexão. Os alertas são auxiliares, baseados nos dados recebidos pelo GPS, e não substituem o controle oficial de jornada, o diário de bordo ou a orientação da empresa e do acordo coletivo aplicável.
