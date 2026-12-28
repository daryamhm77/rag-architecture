# Architekturen

🌍 [فارسی](../architecture.md) · [Türkçe](../tr/architecture.md) · **Deutsch**

Alle Architekturen haben **dieselbe API** (`POST /documents`, `POST /search`, `POST /ask`, `POST /ask/stream`) und führen **denselben RAG-Code** aus. Der einzige Unterschied ist, **wo** jeder Schritt läuft und **wie** die Komponenten kommunizieren. Jeder Unterschied in den Ergebnissen stammt daher aus der Architektur selbst.

Im Code zeigt sich dieser Unterschied nur in einer Schnittstelle: `RetrievalPort` in `src/api/retrieval-port.ts`. Jede Architektur hat ihre eigene Implementierung:

| Architektur | Implementierung | Datei |
|---|---|---|
| Monolith | `LocalRetrieval` — direkter Aufruf | `src/api/ports/local.port.ts` |
| Job-Queue (BullMQ) | `QueueRetrieval` — Indexierung über die Queue | `src/api/ports/queue.port.ts` |
| Event-Stream (Kafka) | `StreamRetrieval` — Indexierung über ein Topic | `src/api/ports/stream.port.ts` |
| Microservices (TCP) | `TcpRetrieval` | `src/api/ports/remote.port.ts` |
| Microservices (gRPC) | `GrpcRetrieval` | `src/api/ports/remote.port.ts` |

## RAG-Pipeline (gemeinsam)

```mermaid
flowchart LR
  subgraph Ingest["Indexierung"]
    A[Dokument: txt / md / pdf] --> B[In Text umwandeln] --> C[In Chunks teilen] --> D[Embedding] --> E[(Vektordatenbank)]
  end
  subgraph Query["Beantwortung — AskPipeline"]
    Q[Frage] --> QE[Embedding der Frage] --> K{Semantischer Cache}
    K -->|hit| R[Antwort]
    K -->|miss| S[HNSW-Suche] --> P[Prompt mit Quellen] --> GW[LLM-Router] --> R
  end
  E -.-> S
```

`AskPipeline` in `src/api/ask-pipeline.ts` ist für alle Architekturen gleich. Die Dauer jedes Schritts (`embed`, `cache`, `search`, `generate`, `ttft`, `rpc`) wird separat gemessen und in der Antwort sowie in Prometheus ausgewiesen.

## 1. Monolith — Port 3001

```mermaid
flowchart LR
  U[Nutzer] -->|HTTP| M["NestJS (ein Prozess)<br/>Parse · Chunk · Embed · Search · LLM"]
  M --> V[(pgvector / Qdrant)]
  M --> O[Ollama]
```

- Der Upload wartet, bis die Indexierung fertig ist (Antwort `201`).
- Der einfachste Fall, ohne internen Netzwerk-Overhead. Da Node single-threaded ist, verlangsamt eine große Datei aber auch alle anderen Anfragen.

## 2. Ereignisgesteuert mit Job-Queue (BullMQ) — Port 3002

```mermaid
flowchart LR
  U[Nutzer] -->|HTTP| A[Queue API]
  A -->|"add job"| R[(Redis · BullMQ)]
  R -->|"consume"| W1[Worker 1]
  R --> W2[Worker 2]
  W1 --> V[(pgvector / Qdrant)]
  W2 --> V
  A -->|search / ask| V
  U -.->|"GET /jobs/:id"| A
```

- Der Upload kehrt sofort mit `202` und einer `jobId` zurück. Die Verarbeitung erfolgt im Worker; bei Fehlern wird der Job bis zu 3-mal mit Backoff wiederholt.
- Anzahl der Worker über `WORKER_REPLICAS`, Parallelität pro Worker über `WORKER_CONCURRENCY`.
- **Job-Queue:** Jede Nachricht geht an genau einen Worker und wird nach der Verarbeitung gelöscht.

## 3. Ereignisgesteuert mit Event-Stream (Kafka / Redpanda) — Port 3006

```mermaid
flowchart LR
  U[Nutzer] -->|HTTP| A[Stream API]
  A -->|"produce"| T[("Topic rag.ingest<br/>3 Partitionen")]
  T -->|"Consumer Group<br/>rag-indexers"| C[Stream-Worker]
  C --> V[(pgvector / Qdrant)]
  C -->|"Job-Status"| R[(Redis)]
  A -.->|"GET /jobs/:id"| R
```

- **Unterschied zur Queue:** Nachrichten werden in ein dauerhaftes Log geschrieben und bleiben auch nach der Verarbeitung erhalten. Jede Consumer Group kann sie von vorn erneut lesen, etwa um den Index mit einem neuen Modell neu aufzubauen. Innerhalb einer Partition bleibt die Reihenfolge erhalten.
- Die Skalierung ist durch die Partitionsanzahl begrenzt: höchstens ein aktiver Consumer pro Partition.
- Die Metrik `rag_stream_lag` zeigt die Anzahl ungelesener Nachrichten.
- Redpanda ist ein Kafka-kompatibler Broker, der als kleiner Prozess ohne JVM läuft und sich für Laptops eignet.

## 4 und 5. Microservices mit TCP oder gRPC — Ports 3003 und 3007

```mermaid
flowchart LR
  U[Nutzer] -->|HTTP| G["API-Gateway (3003)<br/>Cache · LLM"]
  U -->|HTTP| G2["gRPC-Gateway (3007)<br/>Cache · LLM"]
  G -->|"TCP :4000"| RS["Retrieval-Dienst (3005)<br/>Embed · Vector DB"]
  G2 -->|"gRPC :50051<br/>proto/retrieval.proto"| RS
  RS --> V[(pgvector / Qdrant)]
  RS --> OE[Ollama Embeddings]
  G --> OL[Ollama LLM]
  G2 --> OL
```

- Die Zuständigkeiten sind getrennt: Der Retrieval-Dienst besitzt Daten und Embedding-Modell, das Gateway das LLM und den Cache.
- **TCP:** internes Protokoll von NestJS, JSON-Nachrichten, kein typisierter Vertrag.
- **gRPC:** HTTP/2 und Protocol Buffers mit explizitem Vertrag in `proto/retrieval.proto`. Der verbreitete Industriestandard für Kommunikation zwischen Diensten.
- Beide Gateways nutzen denselben Retrieval-Dienst und teilen sich daher die Daten. Jeder Netzwerkaufruf wird als Schritt `rpc` gemessen.

## 6. Edge AI — im Browser

```mermaid
flowchart LR
  subgraph Browser["Browser des Nutzers (Web Worker)"]
    D[Dokumente] --> CH[Gemeinsamer Chunker] --> E5["multilingual-e5-small<br/>(Embedding, 8-Bit)"] --> IDX[(Index im Speicher)]
    Q[Frage] --> E5Q[Embedding der Frage] --> SIM[Kosinus-Ähnlichkeit] --> QW["Qwen2.5-0.5B-Instruct<br/>(4-Bit, WebGPU / WASM)"] --> A[Antwort]
    IDX -.-> SIM
  end
  HF[(Hugging Face)] -.->|"einmaliger Download ~500MB, dann Cache"| Browser
```

- **Code:** `web/src/edge/edge.worker.ts` mit Transformers.js. Die Modelle laufen auf der GPU des Laptops (WebGPU) oder der CPU (WebAssembly).
- Chunker, Prompt und Kosinus-Ähnlichkeit werden aus dem Servercode importiert. Die RAG-Logik ist also identisch, nur der Ausführungsort unterscheidet sich.
- Keine Serverkosten, und die Daten verlassen das Gerät nicht. Dafür sind die Modelle deutlich kleiner, und der erste Download sowie Speicher und Akku des Nutzers werden beansprucht.

## 7. Hybrid — Cloud + lokal, mit AI-Gateway

```mermaid
flowchart LR
  P[AskPipeline] --> RT{LLM-Router}
  RT -->|"primary"| CB1["Circuit Breaker"] --> C["Cloud-LLM<br/>(z. B. Groq)"]
  RT -->|"fallback"| CB2["Circuit Breaker"] --> L["Lokales Ollama"]
  C -. "Fehler / Timeout" .-> RT
```

- **Code:** `src/rag/llm/llm.router.ts` und `src/rag/llm/circuit-breaker.ts`
- Embedding und Suche bleiben lokal. Die Antwort erzeugt das Cloud-Modell.
- **Circuit Breaker:** Nach `LLM_CIRCUIT_FAILURES` aufeinanderfolgenden Fehlern wird der Provider „geöffnet", und Anfragen gehen für `LLM_CIRCUIT_OPEN_MS` ohne Wartezeit an den Fallback. Danach wird eine Testanfrage (half-open) gesendet.
- Bricht eine gestreamte Antwort mittendrin ab, wird nicht gewechselt, da ein Teil der Antwort den Nutzer bereits erreicht hat.
- Für jeden Provider werden Tokens und geschätzte Kosten (nach `LLM_PRICE_*`) erfasst.

## AI-Gateway-Schicht (gemeinsam)

| Funktion | Was sie tut | Einstellung |
|---|---|---|
| Authentifizierung | Schlüssel in `x-api-key` oder `Authorization: Bearer` | `API_KEYS` |
| Rate Limit | Token Bucket pro Client; Antwort `429` und Header `retry-after` | `RATE_LIMIT_RPS`, `RATE_LIMIT_BURST` |
| Semantischer Cache | Eine Frage mit Ähnlichkeit über dem Schwellwert erhält die frühere Antwort. Bei jeder Indexierung oder Löschung wird der Cache geleert | `CACHE_*` |
| Streaming | Antwort Token für Token über SSE und TTFT-Messung | `POST /ask/stream` |
| Fallback und Circuit Breaker | Automatischer Provider-Wechsel | `LLM_FALLBACK_*`, `LLM_CIRCUIT_*` |
| Kosten | Tokens und Dollar pro Provider | `LLM_PRICE_*`, `GET /gateway/status` |

## Austauschbare Komponenten

| Komponente | Optionen | Umgebungsvariable |
|---|---|---|
| Vektordatenbank | `pgvector` (in PostgreSQL), `qdrant` (dedizierte Datenbank), `memory` | `VECTOR_STORE` |
| Embedding-Modell | Jede OpenAI-kompatible API (Standard: Ollama + `bge-m3`) oder `fake` | `EMBEDDING_*` |
| LLM | Lokales Ollama, ein OpenAI-kompatibler Cloud-Dienst oder `fake` | `LLM_*` |

## Observability

```mermaid
flowchart LR
  P1[APIs /metrics] --> PR[Prometheus · alle 15 s]
  P2[Worker /metrics] --> PR
  P3[retrieval /metrics] --> PR
  PR --> GF["Grafana · 18 Diagramme"]
```

| Metrik | Bedeutung |
|---|---|
| `http_request_duration_seconds` | Latenz jedes Endpoints nach `arch`, `route` und `status` |
| `rag_stage_duration_seconds` | Dauer jedes Schritts: `chunk`, `embed`, `store`, `search`, `cache`, `generate`, `rpc` |
| `rag_llm_ttft_seconds` | Zeit bis zum ersten Token bei gestreamten Antworten |
| `rag_llm_requests_total` · `rag_llm_tokens_total` · `rag_llm_cost_usd_total` | LLM-Aufrufe, Tokens und Kosten pro Provider |
| `rag_llm_circuit_state` | Zustand des Circuit Breakers: 0 geschlossen, 0,5 halb offen, 1 offen |
| `rag_cache_requests_total` | Hits und Misses des semantischen Caches |
| `rag_gateway_rejected_total` | Abgelehnte Anfragen (ungültiger Schlüssel oder Rate Limit) |
| `rag_queue_jobs` · `rag_stream_lag` | Tiefe der BullMQ-Queue und Consumer-Lag in Kafka |
| `rag_ingest_documents_total` | Anzahl indexierter, eingereihter oder fehlgeschlagener Dokumente |
| `process_cpu_seconds_total` · `process_resident_memory_bytes` | CPU- und Speicherverbrauch jedes Prozesses |
| `nodejs_eventloop_lag_p99_seconds` | Event-Loop-Verzögerung; zeigt, ob ein Node-Prozess blockiert |
