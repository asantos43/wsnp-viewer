# Privacy

*Last updated: 2026-12-15. [Português abaixo.](#privacidade)*

WSNP Viewer opens web pages that were saved to a file. It is built so that **nothing leaves your computer**.

## What it does not do

- No account, no sign-in, no server of its own.
- No analytics, no telemetry, no advertising, no crash reports sent anywhere.
- No update check (there is no automatic update yet: you install a new release yourself).
- **The application makes no network request at all.** Its own window can only load its own files, and a snapshot's page can only load files that are in
  its own `.wsnp`: everything else it tries (images, scripts, frames, forms, beacons, sockets, navigation) is cancelled before any request is made. WebRTC, which
  does not go through requests, is closed too, and no server's name is looked up. The checks for this are part of the test suite.

## The one time the network is used

When you **click a link to the web** in a snapshot, or one of the links of the application (the source code, the user guide, a snapshot's source address), it
opens in **your default browser**. That is the browser's request, to that site, and the only one.

## What is kept on your computer

In the application's own folder (`~/.config/wsnp-viewer` on Linux, `%APPDATA%\wsnp-viewer` on Windows, `~/Library/Application Support/wsnp-viewer` on macOS):

| What | Where | Why |
| --- | --- | --- |
| Your settings: colour theme, language, how SVG files are shown, the width of the side bar | the window's local storage | so they are as you left them |
| The paths of the snapshots and files that are open (only their names, never their contents) | `session.json` | to open them again at the next start (**Settings ▸ Reopen the files that were open**; off, nothing is kept) |
| The paths of the files you opened lately (up to 10) | `recent-files.json` | **Open Recent**. **Clear Recently Opened** empties it |
| The signers you chose to trust: the fingerprint of a signing key and the name you gave it | `trusted-signers.json` | to tell a key you know from one you do not (see [`MANIFEST-SIGNING.md`](https://github.com/asantos43/wsnp-format/blob/main/MANIFEST-SIGNING.md)). **Stop trusting** removes one |
| The viewer's own signing key: a public key, and the private half encrypted by your system (the keyring, the Keychain or DPAPI) | `signing-key.json` | to sign the files you upgrade. Made the first time you upgrade one. On Linux without a keyring the private half is only obscured: other programs of yours could read it |
| The files Chromium keeps for any window (caches of the interface itself) | the rest of the folder | they hold nothing from your snapshots |

The **contents of a snapshot are never written to disk** by the viewer: it reads them from the `.wsnp` when they are needed and keeps them in memory while the tab is open.
A **password-protected** file is opened the same way: the password you type is used once to derive the key, is never stored, logged or sent, and is not in the session or the recent list (those keep only the file's path, so the next start asks again). The decrypted content stays in memory; the viewer never writes it to disk unless you choose to (**Save As…**, **Save as PDF…**, **Print…**, **Open With…**, **Extract**), and then it asks you first, because the copy is not protected.
When you choose **Protect with a Password…**, **Change Password…** or **Remove Password…**, the viewer writes a new file beside the one that is open (a protected copy, or an unprotected one when you remove the password and confirm it), through a hidden working file in the same folder that is renamed once it has been read back and checked, and removed if anything fails. The passwords you type are used for that one operation: they are never stored, logged or sent, and are not in the session or the recent list. The old file is moved to the system trash only if you tick that box. If the program is killed in the middle, the working file (`.<name>.….part`) may stay beside the original: it is encrypted when a password is being added or changed, and unprotected when one is being removed, so delete it.
The only files it writes are the ones you ask for (**Save As…**, **Extract**, **Save as PDF…**, **Save as .wsnp…**), where you choose, and two exceptions: when you choose **Open With…**, a read-only copy of that one file is written to your system's temporary folder for the application you pick, and removed when the viewer quits; and a ZIP saved by an older PageKeep is converted to a `.wsnp` in your system's temporary folder, to be shown, and that file is deleted when you close the snapshot. The ZIP itself is never changed. When you **upgrade** a snapshot, the new file is written beside the old one and takes its name; the old one goes to your system's trash, where it stays until you empty it. Delete the folder above to remove everything the application kept (the files you upgraded stay as they are, and the next upgrade makes a new key).

## Files and their signatures

A `.wsnp` can carry the public key of the program that wrote it, and a signature. The viewer reads them; it does not send them anywhere. The same key is in every file written by the
same installation of PageKeep, so whoever holds several of your files can tell they came from one installation.

A file you **upgrade** carries this viewer's public key, so whoever holds several of them can tell they were upgraded on the same installation. It also keeps the capture's manifest and signature
inside it (the page's title and address, the date, and the public key that signed it), and names the viewer and its version.

## Changes

A change to this policy is made in this file and noted in `CHANGELOG.md`.

---

# Privacidade

*Última atualização: 2026-12-15.*

O WSNP Viewer abre páginas da web que foram salvas num arquivo. Ele foi feito para que **nada saia do seu computador**.

## O que ele não faz

- Sem conta, sem login, sem servidor próprio.
- Sem análise de uso, sem telemetria, sem publicidade, sem relatórios de falha enviados a lugar nenhum.
- Sem verificação de atualização (ainda não há atualização automática: você instala a nova versão).
- **O aplicativo não faz nenhuma requisição de rede.** A própria janela só carrega os arquivos dela, e a página de um snapshot só carrega arquivos que estão no próprio `.wsnp`: tudo o mais que ela
  tenta (imagens, scripts, quadros, formulários, beacons, sockets, navegação) é cancelado antes de qualquer requisição. O WebRTC, que não passa por requisições, também é fechado, e nenhum nome de servidor é consultado. As verificações disso fazem parte dos testes.

## A única vez em que a rede é usada

Quando você **clica num link da web** num snapshot, ou num dos links do aplicativo (o código-fonte, o guia do usuário, o endereço de origem de um snapshot), ele abre no **seu navegador padrão**. Essa é a requisição
do navegador, àquele site, e a única.

## O que fica no seu computador

Na pasta do próprio aplicativo (`~/.config/wsnp-viewer` no Linux, `%APPDATA%\wsnp-viewer` no Windows, `~/Library/Application Support/wsnp-viewer` no macOS):

| O quê | Onde | Para quê |
| --- | --- | --- |
| Suas configurações: tema de cores, idioma, como os arquivos SVG são mostrados, a largura da barra lateral | o armazenamento local da janela | para ficarem como você deixou |
| Os caminhos dos snapshots e arquivos que estão abertos (só os nomes, nunca o conteúdo) | `session.json` | para abri-los de novo na próxima vez (**Configurações ▸ Reabrir os arquivos que estavam abertos**; desligado, nada é guardado) |
| Os caminhos dos arquivos que você abriu há pouco (até 10) | `recent-files.json` | **Abrir Recente**. **Limpar Abertos Recentemente** esvazia |
| Os assinantes em que você decidiu confiar: a impressão digital de uma chave de assinatura e o nome que você deu | `trusted-signers.json` | para distinguir uma chave que você conhece de uma que não conhece (veja [`MANIFEST-SIGNING.md`](https://github.com/asantos43/wsnp-format/blob/main/MANIFEST-SIGNING.md)). **Deixar de confiar** remove uma |
| A chave de assinatura do próprio visualizador: uma chave pública e a metade privada cifrada pelo sistema (o chaveiro, o Keychain ou a DPAPI) | `signing-key.json` | para assinar os arquivos que você atualizar. Criada na primeira atualização. Num Linux sem chaveiro a metade privada fica apenas ofuscada: outros programas seus poderiam lê-la |
| Os arquivos que o Chromium guarda para qualquer janela (caches da própria interface) | o resto da pasta | não guardam nada dos seus snapshots |

Um arquivo **protegido por senha** é aberto do mesmo modo: a senha que você digita serve uma vez para derivar a chave e nunca é guardada, registrada nem enviada, e não está na sessão nem na lista de recentes (que guardam só o caminho do arquivo, então na próxima vez ela é pedida de novo). O conteúdo decifrado fica na memória; o visualizador nunca o grava em disco, a não ser que você escolha (**Salvar Como…**, **Salvar como PDF…**, **Imprimir…**, **Abrir com…**, **Extrair**), e então ele pergunta antes, porque a cópia não é protegida.

O **conteúdo de um snapshot nunca é gravado em disco** pelo visualizador: ele o lê do `.wsnp` quando precisa e o mantém na memória enquanto a aba está aberta. Os únicos arquivos que ele grava são os que você pede
(**Salvar Como…**, **Extrair**, **Salvar como PDF…**, **Salvar como .wsnp…**), onde você escolhe, e duas exceções: quando você escolhe **Abrir com…**, uma cópia somente leitura desse arquivo é gravada na pasta temporária do sistema para o aplicativo que você escolher, e removida quando o visualizador fecha; e um ZIP salvo por um PageKeep antigo é convertido em um `.wsnp` na pasta temporária do sistema, para ser mostrado, e esse arquivo é apagado quando você fecha o snapshot. O ZIP em si nunca é alterado. Quando você **atualiza** um snapshot, o novo arquivo é gravado ao lado do antigo e fica com o nome dele; o antigo vai para a lixeira do sistema, onde fica até você esvaziá-la. Apague a pasta acima para remover tudo o que o aplicativo guardou (os arquivos atualizados continuam como estão, e a próxima atualização cria uma chave nova).

## Arquivos e suas assinaturas

Um `.wsnp` pode levar a chave pública do programa que o gravou e uma assinatura. O visualizador as lê; não as envia a lugar nenhum. A mesma chave está em todo arquivo gravado pela mesma instalação do PageKeep,
então quem tiver vários dos seus arquivos pode perceber que vieram de uma só instalação.

Um arquivo que você **atualiza** leva a chave pública deste visualizador, então quem tiver vários deles pode perceber que foram atualizados na mesma instalação. Ele também guarda dentro dele o manifesto e a
assinatura da captura (o título e o endereço da página, a data e a chave pública que a assinou), e nomeia o visualizador e a versão dele.

## Mudanças

Uma mudança nesta política é feita neste arquivo e anotada no `CHANGELOG.md`.
