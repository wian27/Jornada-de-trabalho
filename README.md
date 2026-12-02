# Jornada na Estrada

Aplicativo web progressivo para acompanhar a jornada do motorista pelo GPS do celular e consultar os períodos em movimento, parado e sem confirmação do GPS.

## Recursos

- Registro de movimento e paradas a partir da localização do aparelho.
- Histórico local, com classificação das paradas como trabalho ou intervalo.
- Alertas de aproximação de 5h30 em movimento contínuo e de limite diário configurado.
- Limite de jornada configurável para 8, 10 ou 12 horas. A opção de 12 horas depende de autorização em acordo ou convenção coletiva.
- Cálculo de saída e retorno após o descanso informado.

## Estrutura

- `dist/`: arquivos estáticos do aplicativo e a versão web anterior em `dist/versao/`.
- `.openai/hosting.json`: identificação da publicação atual e diretório estático usado pelo site.

Para usar GPS e notificações, publique o conteúdo em um endereço HTTPS. No celular, conceda permissão de localização e de notificações. O registro pelo navegador pode ser interrompido quando o sistema suspende o app; mantenha-o aberto durante o monitoramento.

Os dados do histórico ficam no armazenamento local do navegador. Os alertas são auxiliares, baseados nos dados recebidos pelo GPS, e não substituem o controle oficial de jornada, o diário de bordo ou a orientação da empresa e do acordo coletivo aplicável.
