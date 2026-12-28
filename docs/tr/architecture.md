# Mimariler

🌍 [فارسی](../architecture.md) · **Türkçe** · [Deutsch](../de/architecture.md)

Tüm mimarilerin **aynı API'si** (`POST /documents`, `POST /search`, `POST /ask`, `POST /ask/stream`) vardır ve **aynı RAG kodunu** çalıştırırlar. Tek fark, her adımın **nerede çalıştığı** ve bileşenlerin **nasıl iletişim kurduğudur**. Bu nedenle sonuçlarda görülen her fark mimarinin kendisinden gelir.

Kodda bu fark tek bir arayüzde görünür: `src/api/retrieval-port.ts` içindeki `RetrievalPort`. Her mimarinin kendi uygulaması vardır:

| Mimari | Uygulama | Dosya |
|---|---|---|
| Monolith | `LocalRetrieval` — doğrudan çağrı | `src/api/ports/local.port.ts` |
| İş kuyruğu (BullMQ) | `QueueRetrieval` — kuyruk üzerinden indeksleme | `src/api/ports/queue.port.ts` |
| Olay akışı (Kafka) | `StreamRetrieval` — topic üzerinden indeksleme | `src/api/ports/stream.port.ts` |
| Mikroservisler (TCP) | `TcpRetrieval` | `src/api/ports/remote.port.ts` |
| Mikroservisler (gRPC) | `GrpcRetrieval` | `src/api/ports/remote.port.ts` |

## RAG hattı (ortak)

```mermaid
flowchart LR
  subgraph Ingest["İndeksleme"]
    A[Belge: txt / md / pdf] --> B[Metne dönüştürme] --> C[Chunk'lara bölme] --> D[Embedding] --> E[(Vektör veritabanı)]
  end
  subgraph Query["Yanıtlama — AskPipeline"]
    Q[Soru] --> QE[Soru embedding'i] --> K{Anlamsal önbellek}
    K -->|hit| R[Yanıt]
    K -->|miss| S[HNSW araması] --> P[Kaynaklı prompt] --> GW[LLM Router] --> R
  end
  E -.-> S
```

`src/api/ask-pipeline.ts` içindeki `AskPipeline` tüm mimariler için aynıdır. Her adımın süresi (`embed`, `cache`, `search`, `generate`, `ttft`, `rpc`) ayrı ölçülür; yanıtta ve Prometheus'ta raporlanır.

## 1. Monolith — port 3001

```mermaid
flowchart LR
  U[Kullanıcı] -->|HTTP| M["NestJS (tek süreç)<br/>Parse · Chunk · Embed · Search · LLM"]
  M --> V[(pgvector / Qdrant)]
  M --> O[Ollama]
```

- Yükleme, indeksleme bitene kadar bekler (`201` yanıtı).
- En basit durumdur ve iç ağ yükü yoktur. Ancak Node tek iş parçacıklı olduğu için ağır bir dosya diğer istekleri de yavaşlatır.

## 2. İş kuyruğu ile olay güdümlü (BullMQ) — port 3002

```mermaid
flowchart LR
  U[Kullanıcı] -->|HTTP| A[Queue API]
  A -->|"add job"| R[(Redis · BullMQ)]
  R -->|"consume"| W1[Worker 1]
  R --> W2[Worker 2]
  W1 --> V[(pgvector / Qdrant)]
  W2 --> V
  A -->|search / ask| V
  U -.->|"GET /jobs/:id"| A
```

- Yükleme hemen `202` ve bir `jobId` ile döner. İşleme worker'da yapılır; hata olursa iş backoff ile en fazla 3 kez yeniden denenir.
- Worker sayısı `WORKER_REPLICAS`, her worker'ın paralelliği `WORKER_CONCURRENCY` ile ayarlanır.
- **İş kuyruğu:** Her mesaj tam olarak bir worker'a gider ve işlendikten sonra silinir.

## 3. Olay akışı ile olay güdümlü (Kafka / Redpanda) — port 3006

```mermaid
flowchart LR
  U[Kullanıcı] -->|HTTP| A[Stream API]
  A -->|"produce"| T[("topic rag.ingest<br/>3 partition")]
  T -->|"consumer group<br/>rag-indexers"| C[Stream worker]
  C --> V[(pgvector / Qdrant)]
  C -->|"iş durumu"| R[(Redis)]
  A -.->|"GET /jobs/:id"| R
```

- **Kuyruktan farkı:** Mesajlar kalıcı bir log'a yazılır ve işlendikten sonra da kalır. Her consumer group onları baştan yeniden okuyabilir, örneğin yeni bir modelle indeksi yeniden oluşturmak için. Her partition içinde mesaj sırası korunur.
- Ölçeklenebilirlik partition sayısıyla sınırlıdır: her partition için en fazla bir aktif consumer.
- `rag_stream_lag` metriği okunmamış mesaj sayısını gösterir.
- Redpanda, küçük bir süreçte ve JVM olmadan çalışan, Kafka uyumlu bir broker'dır. Dizüstü bilgisayar için uygundur.

## 4 ve 5. TCP veya gRPC ile mikroservisler — portlar 3003 ve 3007

```mermaid
flowchart LR
  U[Kullanıcı] -->|HTTP| G["API Gateway (3003)<br/>Önbellek · LLM"]
  U -->|HTTP| G2["gRPC Gateway (3007)<br/>Önbellek · LLM"]
  G -->|"TCP :4000"| RS["Retrieval Service (3005)<br/>Embed · Vector DB"]
  G2 -->|"gRPC :50051<br/>proto/retrieval.proto"| RS
  RS --> V[(pgvector / Qdrant)]
  RS --> OE[Ollama embeddings]
  G --> OL[Ollama LLM]
  G2 --> OL
```

- Sorumluluklar ayrılmıştır: Retrieval servisi veriye ve embedding modeline, gateway ise LLM'e ve önbelleğe sahiptir.
- **TCP:** NestJS'in dahili protokolü; JSON mesajlar, tipli sözleşme yok.
- **gRPC:** HTTP/2 ve Protocol Buffers; açık sözleşme `proto/retrieval.proto` içinde. Sektörde servisler arası iletişimin yaygın standardıdır.
- İki gateway de aynı Retrieval servisine bağlıdır, yani verileri ortaktır. Her ağ çağrısı `rpc` adımı olarak ölçülür.

## 6. Edge AI — tarayıcıda

```mermaid
flowchart LR
  subgraph Browser["Kullanıcının tarayıcısı (Web Worker)"]
    D[Belgeler] --> CH[Ortak chunker] --> E5["multilingual-e5-small<br/>(embedding, 8-bit)"] --> IDX[(Bellekte indeks)]
    Q[Soru] --> E5Q[Soru embedding'i] --> SIM[Kosinüs benzerliği] --> QW["Qwen2.5-0.5B-Instruct<br/>(4-bit, WebGPU / WASM)"] --> A[Yanıt]
    IDX -.-> SIM
  end
  HF[(Hugging Face)] -.->|"tek seferlik ~500MB indirme, sonra önbellek"| Browser
```

- **Kod:** `web/src/edge/edge.worker.ts`, Transformers.js ile. Modeller dizüstü bilgisayarın GPU'sunda (WebGPU) veya CPU'sunda (WebAssembly) çalışır.
- Chunker, prompt ve kosinüs benzerliği sunucu kodundan import edilir. Yani RAG mantığı sunucuyla aynıdır, yalnızca çalıştığı yer farklıdır.
- Sunucu maliyeti sıfırdır ve veri cihazdan çıkmaz. Buna karşılık modeller çok daha küçüktür; ilk indirme, kullanıcının belleği ve pili harcanır.

## 7. Hibrit — bulut + yerel, AI Gateway ile

```mermaid
flowchart LR
  P[AskPipeline] --> RT{LLM Router}
  RT -->|"primary"| CB1["circuit breaker"] --> C["Bulut LLM<br/>(ör. Groq)"]
  RT -->|"fallback"| CB2["circuit breaker"] --> L["Yerel Ollama"]
  C -. "hata / timeout" .-> RT
```

- **Kod:** `src/rag/llm/llm.router.ts` ve `src/rag/llm/circuit-breaker.ts`
- Embedding ve arama yerel kalır. Yanıtı bulut modeli üretir.
- **Circuit breaker:** `LLM_CIRCUIT_FAILURES` ardışık hatadan sonra sağlayıcı "açılır" ve `LLM_CIRCUIT_OPEN_MS` boyunca istekler beklemeden yedeğe gider. Ardından bir deneme isteği (half-open) gönderilir.
- Yanıt stream edilirken yarıda kesilirse başka sağlayıcıya geçilmez, çünkü yanıtın bir kısmı kullanıcıya zaten ulaşmıştır.
- Her sağlayıcı için token sayısı ve tahmini maliyet (`LLM_PRICE_*` değerlerine göre) kaydedilir.

## AI Gateway katmanı (ortak)

| Özellik | Ne yapar | Ayar |
|---|---|---|
| Kimlik doğrulama | `x-api-key` veya `Authorization: Bearer` içinde anahtar | `API_KEYS` |
| Hız sınırı | İstemci başına token bucket; `429` yanıtı ve `retry-after` başlığı | `RATE_LIMIT_RPS`, `RATE_LIMIT_BURST` |
| Anlamsal önbellek | Benzerliği eşiğin üstündeki soru önceki yanıtı alır. Her indeksleme veya silmede önbellek boşaltılır | `CACHE_*` |
| Streaming | SSE ile token token yanıt ve TTFT ölçümü | `POST /ask/stream` |
| Fallback ve circuit breaker | Sağlayıcının otomatik değişimi | `LLM_FALLBACK_*`, `LLM_CIRCUIT_*` |
| Maliyet | Sağlayıcı başına token ve dolar | `LLM_PRICE_*`, `GET /gateway/status` |

## Değiştirilebilir bileşenler

| Bileşen | Seçenekler | Ortam değişkeni |
|---|---|---|
| Vektör veritabanı | `pgvector` (PostgreSQL içinde), `qdrant` (özel veritabanı), `memory` | `VECTOR_STORE` |
| Embedding modeli | OpenAI uyumlu herhangi bir API (varsayılan: Ollama + `bge-m3`) veya `fake` | `EMBEDDING_*` |
| LLM | Yerel Ollama, OpenAI uyumlu bir bulut servisi veya `fake` | `LLM_*` |

## İzleme (Observability)

```mermaid
flowchart LR
  P1[API'ler /metrics] --> PR[Prometheus · her 15 sn]
  P2[Worker'lar /metrics] --> PR
  P3[retrieval /metrics] --> PR
  PR --> GF["Grafana · 18 grafik"]
```

| Metrik | Anlamı |
|---|---|
| `http_request_duration_seconds` | `arch`, `route` ve `status` bazında her endpoint'in gecikmesi |
| `rag_stage_duration_seconds` | Her adımın süresi: `chunk`, `embed`, `store`, `search`, `cache`, `generate`, `rpc` |
| `rag_llm_ttft_seconds` | Stream yanıtlarda ilk token'a kadar geçen süre |
| `rag_llm_requests_total` · `rag_llm_tokens_total` · `rag_llm_cost_usd_total` | Sağlayıcı bazında LLM çağrıları, token'lar ve maliyet |
| `rag_llm_circuit_state` | Circuit breaker durumu: 0 kapalı, 0,5 yarı açık, 1 açık |
| `rag_cache_requests_total` | Anlamsal önbellek hit ve miss sayıları |
| `rag_gateway_rejected_total` | Reddedilen istekler (geçersiz anahtar veya hız sınırı) |
| `rag_queue_jobs` · `rag_stream_lag` | BullMQ kuyruk derinliği ve Kafka consumer gecikmesi |
| `rag_ingest_documents_total` | İndekslenen, kuyruğa alınan veya başarısız belge sayısı |
| `process_cpu_seconds_total` · `process_resident_memory_bytes` | Her sürecin CPU ve bellek kullanımı |
| `nodejs_eventloop_lag_p99_seconds` | Event loop gecikmesi; Node sürecinin tıkanmasını gösterir |
