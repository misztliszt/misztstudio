# Novidades

## Não lançado

**Mudanças de comportamento**
- Arquivos em pasta de rede (\\servidor) que você ainda não escolheu pedem confirmação antes de serem acessados (ao abrir um projeto, recuperar a cópia automática ou carregar uma biblioteca de DJ).
- Mudar a velocidade de um clipe agora empurra os clipes seguintes da mesma trilha, em vez de limitar a duração ao espaço livre.
- Miniaturas de alguns sites na importação por link podem não aparecer: só as de sites conhecidos são carregadas.
- Os modelos de legenda e de remoção de fundo serão baixados mais uma vez (agora em versão fixa).
- Uma cópia de recuperação feita por uma versão anterior pode abrir sem as mídias; importe os arquivos de novo.

**Exportação**
- Vinheta e ducking saem como na prévia; o compressor ficou próximo da prévia (é uma aproximação).
- Projetos com muitos clipes ou textos são exportados em lotes, sem estourar o limite de linha de comando do Windows.
- Granulado não suja mais as áreas transparentes; GIF sai como na prévia (primeiro quadro); vídeos gravados em pé mantêm a proporção.
- Se o arquivo de destino estiver bloqueado, o vídeo pronto é salvo com "(recuperado)" no nome, em vez de ser perdido.

**Edição**
- Aparar pela esquerda e dividir mantêm keyframes, rampa de volume e palavras da legenda no lugar certo.
- Separar voz e instrumentos considera a velocidade do clipe.
- Limpar voz, inverter, congelar quadro, plugins VST3, separação no Modo DJ e legendas podem ser cancelados; o resultado não é aplicado se o clipe mudou durante o processamento.
- Remover do projeto uma mídia usada na timeline pede confirmação.
- Uma imagem relocalizada volta a aparecer na prévia.

**Modo DJ**
- Os decks deixaram de ficar mudos.
- Hot cue apagado pode ser desfeito e também se apaga com Delete; Ctrl+S salva o projeto sem sair do Modo DJ.
- Faixas do rekordbox com caracteres como # e & no caminho são encontradas.

**Proteção do trabalho e interface**
- Fechar com gravação em andamento ou não salva pede confirmação; abrir ou criar um projeto não descarta mais a cópia de recuperação sem perguntar.
- Menus de contexto funcionam pelo teclado; em confirmações perigosas o foco começa em Cancelar.
- Barra de título e Modo DJ se ajustam a janelas pequenas.

**Segurança**
- O programa só processa e exporta mídias que você importou ou que vieram de um projeto aberto por você.
- Os componentes de IA vão junto com o app, sem depender de CDN externo.
- A importação por link ignora arquivos de configuração do yt-dlp.

## 1.2.1

**Segurança**
- O Electron foi atualizado da versão 33 (fora do suporte de segurança) para a 45.5.0 (Chromium 156, Node 24), com a versão fixada. Isso traz as correções de segurança do navegador embutido, usado ao importar mídia e abrir links.

## 1.2.0

**Acessibilidade**
- Todos os diálogos agora são anunciados como diálogos (com título), levam o foco para dentro, prendem o Tab, fecham com Esc (pelo botão Fechar/Cancelar, respeitando quando ele está desabilitado) e devolvem o foco ao fechar.
- Os interruptores (liga/desliga) funcionam pelo teclado e são anunciados como interruptores; knobs do Modo DJ são ajustáveis pelas setas, Home/End e Delete.
- Controles deslizantes, listas e campos numéricos ganharam nome acessível; botões só de ícone usam a dica como nome; as dicas também aparecem ao focar com o teclado.
- Menus de contexto marcados como menus; seletores de opção (fps, escala, qualidade) deixaram de se anunciar como abas.
- O texto de dicas e rótulos secundários ficou mais claro (melhor contraste); mensagens de erro e avisos agora podem ser selecionadas e copiadas.

**Interface**
- Clicar duas vezes na prévia não alterna mais a reprodução três vezes.
- O tempo exibido não erra mais o décimo de segundo (ex.: 2,3 s aparecia como 2,2).
- "Corte" (crop) virou "Recorte" e "Corte inicial na mídia" virou "Início na mídia", para não confundir com cortar o clipe.
- Biblioteca livre: uma busca antiga não sobrescreve mais a mais nova; "Carregar mais" continua a busca feita; erro ao adicionar um som agora aparece.
- Plugins VST3 mostram "Procurando plugins…" em vez de "nenhum plugin" enquanto a busca roda; limpar voz não toca nada depois de fechar o diálogo; importar por link não consulta duas vezes ao apertar Enter.
- A tela de erro não cita mais um intervalo fixo de salvamento automático.

**Projeto**
- Documentos do projeto: PROJETO.md, RISCOS.md e CLAUDE.md.

## 1.1.0

**Desempenho**
- A timeline ficou bem mais leve: os clipes não são mais redesenhados a cada quadro de reprodução nem a cada movimento do arrasto, e a seleção por retângulo mede os clipes uma vez só.
- As marcas de batida de cada clipe viraram um único elemento (antes eram milhares de elementos numa música longa).
- Afinação e curva de ducking da exportação rodam em outra thread: exportar com afinação não congela mais a janela.
- O reverb guarda as respostas já calculadas (mexer na duração não recalcula tudo a cada valor); mexer em clipes não reconfigura mais os efeitos das trilhas.
- A forma de onda decodifica uma mídia por vez, não é calculada para arquivos acima de 1 hora (evita estourar a memória) e uma falha passageira não fica guardada para sempre.

**Disco e estabilidade**
- Áudio limpo/processado por plugin: grava em arquivo provisório e só vira cache no fim; o mesmo processamento é reaproveitado em vez de gerar um WAV novo a cada clique; pedidos iguais ao mesmo tempo esperam o mesmo resultado.
- Inverter clipe: falha ou cancelamento não deixam pasta de trabalho nem arquivo parcial; dois pedidos iguais não se atropelam.
- Limpeza automática de restos de tarefas interrompidas (remoção de fundo, separação incompleta, arquivos provisórios, miniaturas antigas). Nada que um projeto possa usar é apagado.

## 1.0.3

**Edição**
- Arrastar vários clipes selecionados move o grupo inteiro, mantendo a distância entre eles.
- Dividir (S), colar, novo texto, marcador e congelar quadro usam a posição exata do cursor, mesmo durante a reprodução (antes podiam errar em até 4 quadros).
- A rampa de velocidade preserva os keyframes de animação e de volume do clipe.
- Dividir uma legenda karaokê mantém o destaque das palavras certo na segunda metade.
- Congelar quadro perto da borda do clipe avisa em vez de criar clipes sobrepostos; colar um clipe cuja mídia foi removida deixou de criar clipes fantasmas.
- Remover a trilha de voz desliga o ducking que a usava (a música não fica mais abaixada para sempre).
- Segurar uma tecla não repete mais play, marcador, dividir etc.; os atalhos [ e ] funcionam no teclado ABNT2; os campos numéricos não alteram o valor só por entrar e sair.

**Modo DJ**
- Limitador na saída: dois decks somados não estouram mais o som nem a gravação do set.
- Hot cues ficam salvos na mídia do projeto (voltam ao recarregar a faixa e ao reabrir o projeto).
- Erro ao abrir um arquivo de áudio agora aparece; separar stems não troca mais a faixa errada se você carregou outra no meio; SYNC ignora o empurrão temporário de andamento do outro deck; o volume master mostra o valor certo ao voltar à tela.

**Áudio ao vivo e gravação**
- Afinação: voltar ao tom certo não desafina mais a nota (antes passava de um semitom por alguns milissegundos), e religar o efeito não toca som antigo.
- Microfone ao vivo: trocar de dispositivo rápido não deixa microfone ou áudio órfãos; falha no retorno nos fones é avisada sem derrubar a voz; microfone desconectado é avisado; o diálogo deixou de redesenhar 60 vezes por segundo à toa.
- Gravar áudio: fechar durante a contagem regressiva não inicia gravação nem a timeline sozinha.

**Estabilidade**
- Fechar o programa encerra yt-dlp, FFmpeg e Python que estivessem rodando (e Cancelar mata também os processos filhos).
- Só uma instância do programa: dar duplo clique em outro projeto abre-o na janela já aberta.
- A fila de exportação não para mais ao fechar a janela no meio de uma exportação.
- Títulos com acento do yt-dlp e linhas de progresso não são mais cortados no meio; a separação de faixas apaga o arquivo temporário grande ao terminar, falhar ou cancelar.
- Textos: erros em inglês do sistema não aparecem mais cruamente; "views" virou "visualizações"; o aviso de exportação concluída não se repete.

## 1.0.2

**Segurança**
- O programa só lê pela interface os arquivos que conhece (mídias importadas, citadas em projetos abertos ou geradas por ele); antes qualquer arquivo do disco podia ser lido.
- A interface só aceita chamadas vindas dela mesma, e a janela ficou com sandbox e sem navegação para fora do app.
- Salvar projeto só grava em arquivos .edproj que você escolheu ou abriu; as preferências recusam valores inválidos; a gravação de tela valida as fontes.
- Importar por link aceita só endereços http(s), e o yt-dlp baixado agora é conferido pelo hash oficial.
- Exportação: caminhos de mídia precisam ser arquivos locais, a LUT é copiada com nome seguro (nomes com apóstrofo não quebram mais) e ids/medidas do projeto são validados.
- Plugins VST3 só carregam se tiverem sido encontrados pela busca de plugins; downloads da biblioteca livre exigem https de servidor público e têm limite de tamanho.
- Política de segurança do conteúdo mais restrita; o modo de desenvolvimento não vale mais no app instalado.

## 1.0.1

**Proteção contra perda de dados**
- O projeto e a cópia de recuperação são gravados com segurança: uma queda de energia no meio de um salvamento não corrompe mais o arquivo, e a versão anterior fica guardada em um arquivo .bak ao lado.
- Ao fechar a janela com alterações não salvas, o programa pergunta antes de sair.
- Projetos corrompidos ou editados à mão agora mostram uma mensagem clara em vez de derrubar o programa; clipes inválidos são descartados com aviso.
- Mídias movidas ou apagadas são avisadas ao abrir o projeto e marcadas na biblioteca; use "Localizar arquivo…" (botão direito) para reconectar.
- Descartar a cópia de recuperação ou a gravação do set DJ agora pede confirmação.
- Erro ao salvar o projeto passa a aparecer na tela.

**Exportação**
- Exportar por cima de um arquivo existente e falhar não apaga mais o arquivo antigo (a exportação grava num arquivo provisório e só troca no fim).
- Timelines com muitos clipes não estouram mais o limite de linha de comando do Windows.
- Velocidade inválida em um projeto não trava mais o programa.
- Legendas animadas (karaokê, palavra a palavra) exportam sem congelar a janela.

**Correções**
- Arrastar um clipe para outra trilha não interrompe mais o arrasto.
- Gravação de tela: fechar o diálogo durante a contagem regressiva não deixa mais o atalho global e a gravação presos.
- Remover fundo: cancelar durante a preparação apaga os quadros temporários; falhas ao carregar o modelo agora aparecem em vez de travar.

## 1.0.0

**Modo DJ**
- Dois decks com BPM e grade de batidas, SYNC, trava de tom, 8 hot cues, loops e empurrão de andamento.
- Mixer com EQ de 3 bandas, filtro, faders, crossfader, medidores e stems ao vivo (voz, bateria, baixo, outros).
- Tons na roda Camelot com aviso de mixagem harmônica.
- Importa a biblioteca do rekordbox (XML), Traktor (NML), Serato (tags) e Engine DJ.
- Grava o set direto para a timeline (áudio exato e/ou clipes editáveis por deck).

**Áudio**
- Microfone ao vivo para VRChat, Discord e lives: afinação em tempo real, noise gate, EQ, compressor e reverb, com saída para o VB-CABLE.
- Detecção do tom da música, aplicável na afinação da trilha.
- Limpar voz com ajuste fino e prévia antes/depois.
- Detecção de BPM mais precisa (erro abaixo de 0,1 BPM).
- Biblioteca livre de músicas e efeitos sonoros Creative Commons, com créditos para a descrição do vídeo.

**Edição e conforto**
- Pesquisa do YouTube dentro do app.
- Gravação de tela com áudio do sistema e microfone em trilhas separadas.
- Exportação em segundo plano, com fila.
- Histórico de desfazer visual (Ctrl+H).
- Preferências: pastas, qualidade da prévia, proxies, salvamento automático e atalhos personalizáveis.
- Atualização automática pelas Releases do GitHub.

**Correções**
- Exportar um clipe com giro ou zoom junto com brilho/contraste travava o FFmpeg.

## 0.8.0

Primeira versão com instalador: edição multitrilha, mixer, afinação automática, separação de voz e instrumentos, legendas, remoção de fundo, VST3 e importação por link.
