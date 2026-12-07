# Plano de Desenvolvimento: Obsidian Manual GitHub Sync

**Objetivo:** Clonar, auditar e refatorar o repositório base [`giljae/obsidian-github-sync`](https://github.com/giljae/obsidian-github-sync) para criar um plugin pessoal, seguro e determinístico de sincronização manual para Obsidian (Desktop e Mobile).  
**Repositório na Nuvem:** GitHub (repositório privado como raiz/base de dados em nuvem).

---

## Visão Geral e Premissas Arquiteturais

1. **Zero Automação em Segundo Plano:** Nenhuma rotina de `setInterval`, *file watchers* (`vault.on('modify')`, `create`, `delete`, `rename`) ou sincronização automática no *startup* (`onLayoutReady`) será mantida. Toda operação de rede exige gatilho explícito do usuário.
2. **Fluxo Determinístico de Sessão:**
   - **Início da Sessão (PC ou Celular):** Execução manual do comando **Pull** para alinhar o cofre local ao estado mais recente do repositório remoto no GitHub.
   - **Fim da Sessão:** Execução manual do comando **Push** para empacotar, validar hashes e enviar apenas os arquivos modificados/criados/removidos.
3. **Identidade Própria e Limpeza de Dependências:**
   - Atualização de `manifest.json` e `package.json` (`id`, `name`, `author`, `authorUrl`, `description`).
   - Substituição de bibliotecas pesadas (como `isomorphic-git`, se presente) por chamadas diretas à **GitHub Git Data API / Contents API** via `requestUrl` nativo do Obsidian (`obsidian` API), reduzindo consumo de RAM no Android/iOS e eliminando riscos de CORS.

---

## Fase 1: Clone, Auditoria de Segurança e Limpeza Base

### 1.1. Preparação do Repositório Local
- Clonar `https://github.com/giljae/obsidian-github-sync` para o ambiente local.
- Remover o histórico Git original (`rm -rf .git`) e inicializar um novo repositório limpo (`git init`) vinculado à sua conta pessoal do GitHub.
- Atualizar metadados em `manifest.json` e `package.json`:
  - `id`: `manual-github-vault-sync`
  - `name`: `Manual GitHub Vault Sync`
  - `author`: Seu nome / usuário do GitHub
  - `isDesktopOnly`: `false` (garantir compatibilidade total com mobile).

### 1.2. Pente-Fino de Segurança e Rede (Checklist de Auditoria)
O agente de desenvolvimento deve inspecionar integralmente `src/` e `.github/workflows/` aplicando os seguintes cortes:
- **Auditoria de Endpoints:** Verificar todas as ocorrências de `fetch`, `requestUrl`, `XMLHttpRequest` ou `axios`. Garantir que **100% das requisições** apontem exclusivamente para `https://api.github.com`. Remover qualquer telemetria, analytics, verificador de atualização externa ou proxy OAuth de terceiros.
- **Remoção de Fluxo OAuth Amplo:** Deletar telas, métodos e constantes ligados ao *GitHub Device Flow* ou OAuth Apps que solicitem escopo global `repo`.
- **Proteção contra Vazamento de Credenciais:**
  - Garantir que `.obsidian/plugins/manual-github-vault-sync/data.json` esteja *hardcoded* na lista de exclusão absoluta (`IGNORED_PATHS`), impossibilitando seu envio mesmo que você habilite o sync da pasta `.obsidian/`.
  - Adicionar validação para nunca logar o token no console (`console.log` / `Notice`).

### 1.3. Erradicação de Sincronização Automática / Forçada
- Localizar e remover todos os registros de eventos do ciclo de vida do cofre que disparam sync:
  - `this.registerEvent(this.app.vault.on(...))`
  - `this.registerInterval(...)`
  - Gatilhos automáticos dentro de `onload()` ou `app.workspace.onLayoutReady(...)`.
- Remover flags de configuração como `autoSyncOnStartup`, `syncIntervalMinutes` e `syncOnSave`.

---

## Fase 2: Reforço de Autenticação (Fine-grained PAT)

### 2.1. Configuração de Credenciais Restritas
O plugin aceitará exclusivamente um **Fine-grained Personal Access Token (PAT)** gerado no GitHub com escopo mínimo:
- **Repository access:** *Only select repositories* -> Selecionar apenas o repositório privado do cofre.
- **Permissions -> Repository permissions:**
  - `Contents`: **Read and write** (leitura/escrita de blobs, trees, commits e refs).
  - `Metadata`: **Read-only** (obrigatório por padrão pelo GitHub).
  - Todas as demais permissões: **No access**.

### 2.2. Validação de Conexão na Aba de Configurações (`SettingsTab`)
- Campos obrigatórios na UI de configurações:
  - `GitHub Owner` (usuário dono do repositório)
  - `Repository Name` (nome exato do repositório privado)
  - `Branch` (padrão: `main`)
  - `Fine-grained PAT` (campo tipo `password` / mascarado)
  - `Excluded Folders/Patterns` (lista separada por vírgula; ex.: `.obsidian/workspace.json, .trash/`)
- **Botão "Testar Conexão & Permissões":**
  - Executa `GET /repos/{owner}/{repo}` via `requestUrl` com `Authorization: Bearer <PAT>`.
  - Verifica o status `200` e as permissões para confirmar acesso ao repositório específico antes de liberar os comandos de Pull e Push.

---

## Fase 3: Controle de Versão Local Baseado em Hashing

Para evitar perda de dados, sobrescrita silenciosa e consumo excessivo de API, o plugin manterá um arquivo de estado local (`.obsidian/plugins/manual-github-vault-sync/sync-state.json`, também excluído do sync).

### 3.1. Estrutura do Índice Local (`sync-state.json`)
```json
{
  "lastSyncedCommitSha": "a1b2c3d4e5f6...",
  "lastSyncTimestamp": "2026-12-07T18:00:00Z",
  "files": {
    "Notas/Arquitetura.md": {
      "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      "gitBlobSha": "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
      "mtime": 1765144800000,
      "size": 2048
    }
  }
}
```

### 3.2. Cálculo de Hash e Detecção de Estado (Diff Triplo)
Antes de qualquer operação de rede, o motor local varre os arquivos elegíveis do cofre (`vault.getFiles()`) e calcula o hash **SHA-256** (via Web Crypto API nativa `crypto.subtle.digest('SHA-256', arrayBuffer)`, compatível com Desktop e Mobile sem dependências externas) para arquivos modificados (`mtime` diferente do registrado).

A comparação entre **Estado Local Atual**, **Índice Local (`sync-state.json`)** e **Árvore Remota (`Git Tree`)** classifica cada caminho em:
1. **Unchanged:** `localHash == stateHash` e `remoteBlobSha == stateBlobSha`.
2. **Local Only Modified / Created:** `localHash != stateHash` (ou ausente no `state`) e `remoteBlobSha == stateBlobSha`. *(Seguro para Push)*.
3. **Local Deleted:** Presente no `state`, ausente no disco local, e `remoteBlobSha == stateBlobSha`. *(Seguro para remoção no Push)*.
4. **Remote Only Updated / Created:** `localHash == stateHash` e `remoteBlobSha != stateBlobSha`. *(Seguro para Pull)*.
5. **CONFLICT (Divergência Real):** `localHash != stateHash` **E** `remoteBlobSha != stateBlobSha` (ambos os dispositivos editaram o mesmo arquivo desde o último sync).

---

## Fase 4: Arquitetura de Fluxo Manual (Comandos Pull e Push)

### 4.1. Interface e Gatilhos Explícitos
- **Command Palette (`addCommand`):**
  - `Manual GitHub Sync: Pull (Baixar alterações do GitHub)`
  - `Manual GitHub Sync: Push (Enviar alterações para o GitHub)`
  - `Manual GitHub Sync: Verificar Status / Diff Local`
- **Ribbon Icons (Barra Lateral / Menu Mobile):**
  - Ícone dedicado para **Pull** (`download-cloud`) e ícone dedicado para **Push** (`upload-cloud`), com feedback visual via `Notice` e barra de status (`StatusBarItem`).

### 4.2. Pipeline de Execução: Comando `PULL`
1. **Bloqueio de Concorrência:** Ativa `isSyncing = true` para impedir cliques duplos.
2. **Leitura do HEAD Remoto:** Consulta `GET /repos/{owner}/{repo}/git/ref/heads/{branch}` para obter o `latestRemoteCommitSha`.
   - Se `latestRemoteCommitSha === state.lastSyncedCommitSha`, exibe `Notice("Cofre já está atualizado com o GitHub.")` e encerra (zero downloads extras).
3. **Obtenção da Árvore Remota:** Consulta `GET /repos/{owner}/{repo}/git/trees/{treeSha}?recursive=1`.
4. **Verificação de Segurança Pré-Sobrescrita:**
   - Calcula os hashes locais atuais.
   - Se algum arquivo alterado remotamente também tiver sido modificado localmente (`CONFLICT`), **aborta a sobrescrita destrutiva** daquele arquivo, salva a versão remota como `NomeDoArquivo.conflict-remote.md` (ou exibe modal de escolha: *Manter Local*, *Sobrescrever com Remoto*, *Salvar Ambos*) e aplica normalmente os demais arquivos sem conflito.
5. **Aplicação Atômica no Cofre:**
   - Baixa blobs novos/alterados via `GET /repos/{owner}/{repo}/git/blobs/{file_sha}` (decodificando Base64 para `ArrayBuffer` para preservar notas `.md` e anexos binários como imagens/PDFs).
   - Remove localmente arquivos que foram deletados no remoto (apenas se `localHash === stateHash`, garantindo que edições locais não salvas nunca sejam apagadas).
6. **Atualização do Estado:** Atualiza `sync-state.json` com o novo `lastSyncedCommitSha` e os novos hashes.

### 4.3. Pipeline de Execução: Comando `PUSH`
1. **Bloqueio de Concorrência:** Ativa `isSyncing = true`.
2. **Trava Anti-Perda de Dados (Fast-Forward Check):**
   - Consulta `GET /repos/{owner}/{repo}/git/ref/heads/{branch}`.
   - **Regra Crítica:** Se `latestRemoteCommitSha !== state.lastSyncedCommitSha`, o plugin **bloqueia imediatamente o Push** e exibe:
     > *"Push bloqueado: existem alterações mais recentes no GitHub que ainda não foram baixadas. Execute o comando PULL antes de enviar."*
   - Isso impede que um dispositivo desatualizado sobrescreva ou apague o trabalho feito no outro dispositivo.
3. **Cálculo de Diff Local:**
   - Compara hashes SHA-256 atuais do cofre contra `sync-state.json`.
   - Se não houver arquivos criados, modificados ou deletados, exibe `Notice("Nenhuma alteração local para enviar.")` e encerra.
4. **Commit Atômico via Git Data API (1 único commit por sessão):**
   - Cria blobs (`POST /repos/{owner}/{repo}/git/blobs`) apenas para os arquivos novos ou modificados (em Base64).
   - Cria uma nova árvore (`POST /repos/{owner}/{repo}/git/trees`) referenciando `base_tree: lastRemoteTreeSha`, adicionando os novos blobs e marcando arquivos deletados localmente com `sha: null`.
   - Cria o commit (`POST /repos/{owner}/{repo}/git/commits`) com mensagem padronizada (ex.: `vault sync [mobile/desktop]: YYYY-MM-DD HH:mm`).
   - Atualiza a referência da branch (`PATCH /repos/{owner}/{repo}/git/refs/heads/{branch}`).
5. **Atualização do Estado:** Grava o novo `commitSha`, `gitBlobSha` e `sha256` de cada arquivo em `sync-state.json`.

---

## Fase 5: Build, Instalação Local (Desktop & Mobile) e Testes

Como o plugin é de uso privado e não será publicado na loja pública *Community Plugins*, sua instalação é feita localmente e confinada apenas à pasta do cofre alvo (escopo por cofre, sem instalação global no sistema).

### 5.1. Compilação dos Artefatos de Produção
1. No diretório raiz do repositório do plugin, executar:
   ```bash
   npm install
   npm run build
   ```
2. Verificar a geração do bundle `main.js` (via `esbuild`) livre de módulos exclusivos do Node.js (`fs`, `path`, `child_process`), garantindo compatibilidade com o motor WebView do Android e iOS (`"isDesktopOnly": false` no `manifest.json`).
3. Separar em uma pasta temporária nomeada `manual-github-vault-sync/` exclusivamente os **3 arquivos de runtime**:
   - `main.js` (código compilado)
   - `manifest.json` (identificador, versão e compatibilidade)
   - `styles.css` (opcional, se houver estilos customizados)

### 5.2. Instalação e Testes no PC (Desktop — Windows / macOS / Linux)
1. **Localizar o diretório oculto do cofre:**
   - Navegar até a pasta raiz do cofre de testes (ou do cofre principal após validação) e exibir arquivos ocultos (`Ctrl + H` no Linux/gerenciadores ou *Mostrar itens ocultos* no Explorador do Windows).
   - Abrir `<CaminhoDoSeuCofre>/.obsidian/plugins/`. Se a subpasta `plugins` ainda não existir, criá-la manualmente.
2. **Copiar os arquivos do plugin:**
   - Colar a pasta `manual-github-vault-sync/` dentro de `<CaminhoDoSeuCofre>/.obsidian/plugins/`, resultando na estrutura exata:
     ```text
     <CaminhoDoSeuCofre>/
     └── .obsidian/
         └── plugins/
             └── manual-github-vault-sync/
                 ├── main.js
                 ├── manifest.json
                 └── styles.css
     ```
3. **Ativar e validar no Obsidian Desktop:**
   - Abrir o Obsidian -> **Configurações (ícone de engrenagem)** -> **Plugins da comunidade (Community plugins)**.
   - Caso esteja no modo restrito, clicar em **Ativar plugins da comunidade (Turn on community plugins)**.
   - Clicar no botão de recarregar lista (ícone de seta circular ao lado de *Plugins instalados*) -> localizar **Manual GitHub Vault Sync** -> ativar a chave seletora.
   - Abrir o DevTools (`Ctrl + Shift + I`) na aba *Console* para confirmar ausência de erros de carregamento (`onload`), acessar a aba de configurações do plugin, inserir `Owner`, `Repo`, `Branch` e o `Fine-grained PAT`, e clicar em **Testar Conexão & Permissões**.

### 5.3. Instalação e Testes em Dispositivos Móveis (Android e iOS)
Como o Obsidian Mobile não oferece seletor gráfico para instalar `.zip` de plugins externos diretamente pela interface, a instalação consiste em transferir a pasta `manual-github-vault-sync/` para o diretório `.obsidian/plugins/` dentro do armazenamento do cofre no aparelho.

#### A. Android (Transferência Direta ou Nuvem)
1. **Criar o cofre local no aparelho:** Abrir o Obsidian no Android e criar um cofre vazio (ex.: `MeuCofre`) no armazenamento interno (ex.: `/storage/emulated/0/Documents/MeuCofre`) ou selecionar a pasta existente.
2. **Transferir a pasta do plugin:**
   - **Método 1 (Cabo USB / Gerenciador de Arquivos):** Conectar o Android ao PC via USB (modo *Transferência de arquivos / MTP*) ou usar um gerenciador no celular com exibição de pastas ocultas ativada (ex.: *Solid Explorer* / *Cx File Explorer*). Copiar a pasta `manual-github-vault-sync/` para `/storage/emulated/0/Documents/MeuCofre/.obsidian/plugins/`.
   - **Método 2 (Compactação via Nuvem/Mensageiro):** Compactar `manual-github-vault-sync/` em `manual-github-vault-sync.zip` no PC, enviar para o celular (Google Drive, Telegram *Mensagens Salvas* ou LocalSend) e extrair diretamente dentro de `MeuCofre/.obsidian/plugins/`.
3. **Ativar e testar no Android:**
   - Fechar e reabrir o Obsidian no Android (ou recarregar em *Configurações -> Plugins da comunidade*).
   - Ativar **Plugins da comunidade**, habilitar **Manual GitHub Vault Sync**, inserir as mesmas credenciais (`Owner`, `Repo`, `Branch` e `Fine-grained PAT`) e executar o primeiro **Pull** para baixar todas as notas do repositório.

#### B. iOS / iPadOS (iCloud Drive ou Arquivos)
1. **Criar o cofre no iPhone/iPad:** Abrir o Obsidian no iOS e criar um cofre escolhendo **Armazenar no iCloud** (cria `iCloud Drive/Obsidian/<NomeDoCofre>`) ou **No meu iPhone** (cria `No meu iPhone/Obsidian/<NomeDoCofre>`).
2. **Transferir a pasta do plugin:**
   - **Via iCloud (recomendado se usar Mac/PC com iCloud):** Enviar `manual-github-vault-sync/` para `iCloud Drive/Obsidian/<NomeDoCofre>/.obsidian/plugins/`.
   - **Via app Arquivos (Files) no iOS:** Transferir `manual-github-vault-sync.zip` via AirDrop/Drive, tocar no `.zip` dentro do app **Arquivos** para descompactar e mover a pasta resultante para `No meu iPhone/Obsidian/<NomeDoCofre>/.obsidian/plugins/`.
3. **Ativar e testar no iOS:**
   - Abrir o Obsidian -> **Configurações** -> **Plugins da comunidade** -> ativar o modo de plugins comunitários -> ativar **Manual GitHub Vault Sync**.
   - Configurar o `Fine-grained PAT`, executar **Testar Conexão & Permissões** e rodar um **Pull** seguido de edição de teste e **Push**.

### 5.4. Matriz de Testes Obrigatórios antes do Uso Real
Executar em um **Cofre de Testes** conectado a um repositório privado descartável antes de apontar para o cofre principal:
- [ ] **Teste 1 (Push Inicial — Desktop):** Criar notas e anexar uma imagem -> Executar `Push` -> Validar commit único no GitHub e integridade da imagem.
- [ ] **Teste 2 (Pull Limpo — Mobile):** Após instalar no celular, executar `Pull` -> Validar download completo das notas e criação local do `sync-state.json`.
- [ ] **Teste 3 (Trava de Segurança Pré-Push):** Editar uma nota no Desktop e dar `Push`; no Mobile, editar outra nota **sem** dar `Pull` antes e tentar executar `Push` -> Validar bloqueio imediato exigindo `Pull` primeiro.
- [ ] **Teste 4 (Resolução de Conflito):** Editar a **mesma linha** de uma nota no Desktop (`Push`) e no Mobile (sem `Pull`) -> Executar `Pull` no Mobile -> Validar preservação de ambas as versões sem perda de texto.
- [ ] **Teste 5 (Exclusão Segura):** Apagar uma nota no Mobile -> `Push` -> `Pull` no Desktop -> Validar remoção limpa no Desktop.
- [ ] **Teste 6 (Isolamento de Credenciais):** Verificar no repositório remoto do GitHub que nem o PAT nem `data.json` ou `sync-state.json` foram enviados.