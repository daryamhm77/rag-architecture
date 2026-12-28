# معماری‌ها

🌍 **فارسی** · [Türkçe](tr/architecture.md) · [Deutsch](de/architecture.md)

همه‌ی معماری‌ها **یک API یکسان** دارند (`POST /documents`، `POST /search`، `POST /ask`، `POST /ask/stream`) و **یک کد RAG یکسان** را اجرا می‌کنند. تنها تفاوت، **محل اجرای** هر مرحله و **نحوه‌ی ارتباط** اجزا است. به همین دلیل، هر تفاوتی که در نتایج دیده شود، از خود معماری می‌آید.

در کد، این تفاوت فقط در یک رابط دیده می‌شود: `RetrievalPort` در `src/api/retrieval-port.ts`. هر معماری یک پیاده‌سازی از آن دارد:

| معماری | پیاده‌سازی | فایل |
|---|---|---|
| Monolith | `LocalRetrieval` — فراخوانی مستقیم | `src/api/ports/local.port.ts` |
| صف (BullMQ) | `QueueRetrieval` — ایندکس از طریق صف | `src/api/ports/queue.port.ts` |
| جریان رویداد (Kafka) | `StreamRetrieval` — ایندکس از طریق topic | `src/api/ports/stream.port.ts` |
| Microservices (TCP) | `TcpRetrieval` | `src/api/ports/remote.port.ts` |
| Microservices (gRPC) | `GrpcRetrieval` | `src/api/ports/remote.port.ts` |

## خط لوله‌ی RAG (مشترک)

```mermaid
flowchart LR
  subgraph Ingest["ایندکس‌سازی"]
    A[سند: txt / md / pdf] --> B[تبدیل به متن] --> C[تقسیم به chunk] --> D[Embedding] --> E[(پایگاه‌داده‌ی برداری)]
  end
  subgraph Query["پاسخ‌گویی — AskPipeline"]
    Q[سؤال] --> QE[Embedding سؤال] --> K{کش معنایی}
    K -->|hit| R[پاسخ]
    K -->|miss| S[جست‌وجوی HNSW] --> P[prompt با منابع] --> GW[LLM Router] --> R
  end
  E -.-> S
```

`AskPipeline` در `src/api/ask-pipeline.ts` برای همه‌ی معماری‌ها یکسان است. زمان هر مرحله (`embed`، `cache`، `search`، `generate`، `ttft`، `rpc`) جداگانه اندازه‌گیری و در پاسخ و Prometheus گزارش می‌شود.

## ۱. Monolith — پورت 3001

```mermaid
flowchart LR
  U[کاربر] -->|HTTP| M["NestJS (یک فرایند)<br/>Parse · Chunk · Embed · Search · LLM"]
  M --> V[(pgvector / Qdrant)]
  M --> O[Ollama]
```

- آپلود تا پایان ایندکس‌سازی منتظر می‌ماند (پاسخ `201`).
- ساده‌ترین حالت است و سربار شبکه‌ی داخلی ندارد. اما چون Node تک‌نخی است، یک فایل سنگین بقیه‌ی درخواست‌ها را هم کند می‌کند.

## ۲. Event-driven با صف کار (BullMQ) — پورت 3002

```mermaid
flowchart LR
  U[کاربر] -->|HTTP| A[Queue API]
  A -->|"add job"| R[(Redis · BullMQ)]
  R -->|"consume"| W1[Worker 1]
  R --> W2[Worker 2]
  W1 --> V[(pgvector / Qdrant)]
  W2 --> V
  A -->|search / ask| V
  U -.->|"GET /jobs/:id"| A
```

- آپلود فوراً با `202` و یک `jobId` برمی‌گردد. پردازش در worker انجام می‌شود و اگر خطا رخ دهد، کار تا ۳ بار با backoff دوباره تلاش می‌شود.
- تعداد worker ها با `WORKER_REPLICAS` و موازی‌سازی هر worker با `WORKER_CONCURRENCY` تنظیم می‌شود.
- **صف کار:** هر پیام دقیقاً به یک worker می‌رسد و پس از انجام، حذف می‌شود.

## ۳. Event-driven با جریان رویداد (Kafka / Redpanda) — پورت 3006

```mermaid
flowchart LR
  U[کاربر] -->|HTTP| A[Stream API]
  A -->|"produce"| T[("topic rag.ingest<br/>۳ partition")]
  T -->|"consumer group<br/>rag-indexers"| C[Stream worker]
  C --> V[(pgvector / Qdrant)]
  C -->|"وضعیت کار"| R[(Redis)]
  A -.->|"GET /jobs/:id"| R
```

- **تفاوت با صف:** پیام‌ها در یک log ماندگار نوشته می‌شوند و پس از پردازش هم باقی می‌مانند. هر consumer group می‌تواند آن‌ها را از ابتدا دوباره بخواند، مثلاً برای ساخت دوباره‌ی ایندکس با مدل جدید. ترتیب پیام‌ها در هر partition حفظ می‌شود.
- مقیاس‌پذیری با تعداد partition محدود است: حداکثر یک consumer فعال برای هر partition.
- متریک `rag_stream_lag` تعداد پیام‌های خوانده‌نشده را نشان می‌دهد.
- Redpanda یک broker سازگار با Kafka است که در یک فرایند کوچک و بدون JVM اجرا می‌شود و برای لپ‌تاپ مناسب است.

## ۴ و ۵. Microservices با TCP یا gRPC — پورت‌های 3003 و 3007

```mermaid
flowchart LR
  U[کاربر] -->|HTTP| G["API Gateway (3003)<br/>کش · LLM"]
  U -->|HTTP| G2["gRPC Gateway (3007)<br/>کش · LLM"]
  G -->|"TCP :4000"| RS["Retrieval Service (3005)<br/>Embed · Vector DB"]
  G2 -->|"gRPC :50051<br/>proto/retrieval.proto"| RS
  RS --> V[(pgvector / Qdrant)]
  RS --> OE[Ollama embeddings]
  G --> OL[Ollama LLM]
  G2 --> OL
```

- مسئولیت‌ها جدا شده‌اند: سرویس Retrieval مالک داده و مدل embedding است و gateway مالک LLM و کش.
- **TCP:** پروتکل داخلی NestJS، با پیام‌های JSON و بدون قرارداد نوع‌دار.
- **gRPC:** HTTP/2 و Protocol Buffers، با قرارداد صریح در `proto/retrieval.proto`. استاندارد رایج ارتباط بین سرویس‌ها در صنعت است.
- هر دو gateway به یک سرویس Retrieval وصل‌اند، پس داده‌ی مشترک دارند. هر تماس شبکه‌ای به‌عنوان مرحله‌ی `rpc` اندازه‌گیری می‌شود.

## ۶. Edge AI — داخل مرورگر

```mermaid
flowchart LR
  subgraph Browser["مرورگر کاربر (Web Worker)"]
    D[اسناد] --> CH[chunker مشترک] --> E5["multilingual-e5-small<br/>(embedding, 8-bit)"] --> IDX[(ایندکس در حافظه)]
    Q[سؤال] --> E5Q[embedding سؤال] --> SIM[شباهت کسینوسی] --> QW["Qwen2.5-0.5B-Instruct<br/>(4-bit, WebGPU / WASM)"] --> A[پاسخ]
    IDX -.-> SIM
  end
  HF[(Hugging Face)] -.->|"دانلود یک‌باره ~۵۰۰MB، سپس cache"| Browser
```

- **کد:** `web/src/edge/edge.worker.ts`، با Transformers.js. مدل‌ها روی GPU لپ‌تاپ (WebGPU) یا CPU (WebAssembly) اجرا می‌شوند.
- chunker، prompt و شباهت کسینوسی از همان کد سرور import می‌شوند. پس منطق RAG با سرور یکسان است و فقط محل اجرا فرق دارد.
- هزینه‌ی سرور صفر است و داده از دستگاه خارج نمی‌شود. در عوض مدل‌ها بسیار کوچک‌ترند و دانلود اولیه و حافظه و باتری دستگاه کاربر مصرف می‌شود.

## ۷. Hybrid — ابر + محلی، با AI Gateway

```mermaid
flowchart LR
  P[AskPipeline] --> RT{LLM Router}
  RT -->|"primary"| CB1["circuit breaker"] --> C["LLM ابری<br/>(مثلاً Groq)"]
  RT -->|"fallback"| CB2["circuit breaker"] --> L["Ollama محلی"]
  C -. "خطا / timeout" .-> RT
```

- **کد:** `src/rag/llm/llm.router.ts` و `src/rag/llm/circuit-breaker.ts`
- Embedding و جست‌وجو محلی می‌مانند. پاسخ را مدل ابری می‌سازد.
- **Circuit breaker:** پس از `LLM_CIRCUIT_FAILURES` خطای پیاپی، provider «باز» می‌شود و تا `LLM_CIRCUIT_OPEN_MS` درخواست‌ها بدون صبر به fallback می‌روند. سپس یک درخواست آزمایشی (half-open) می‌فرستد.
- اگر پاسخ در حال stream باشد و وسط کار قطع شود، به provider دیگر نمی‌رود، چون بخشی از پاسخ قبلاً برای کاربر رفته است.
- برای هر provider تعداد توکن‌ها و هزینه‌ی تخمینی (بر اساس `LLM_PRICE_*`) ثبت می‌شود.

## لایه‌ی AI Gateway (مشترک)

| قابلیت | چه می‌کند | تنظیم |
|---|---|---|
| احراز هویت | کلید در `x-api-key` یا `Authorization: Bearer` | `API_KEYS` |
| محدودیت نرخ | token bucket برای هر کلاینت؛ پاسخ `429` و هدر `retry-after` | `RATE_LIMIT_RPS`، `RATE_LIMIT_BURST` |
| کش معنایی | سؤالی با شباهت ≥ آستانه، پاسخ قبلی را می‌گیرد. با هر ایندکس یا پاک کردن داده، کش خالی می‌شود | `CACHE_*` |
| Streaming | پاسخ توکن‌به‌توکن با SSE و اندازه‌گیری TTFT | `POST /ask/stream` |
| Fallback و circuit breaker | جایگزینی خودکار provider | `LLM_FALLBACK_*`، `LLM_CIRCUIT_*` |
| هزینه | توکن‌ها و دلار به تفکیک provider | `LLM_PRICE_*`، `GET /gateway/status` |

## اجزای قابل تعویض

| بخش | گزینه‌ها | متغیر محیطی |
|---|---|---|
| پایگاه‌داده‌ی برداری | `pgvector` (داخل PostgreSQL)، `qdrant` (پایگاه‌داده‌ی اختصاصی)، `memory` | `VECTOR_STORE` |
| مدل embedding | هر API سازگار با OpenAI (پیش‌فرض: Ollama + `bge-m3`)، یا `fake` | `EMBEDDING_*` |
| LLM | Ollama محلی، یک سرویس ابری سازگار با OpenAI، یا `fake` | `LLM_*` |

## پایش (Observability)

```mermaid
flowchart LR
  P1[API ها /metrics] --> PR[Prometheus · هر ۱۵ ثانیه]
  P2[worker ها /metrics] --> PR
  P3[retrieval /metrics] --> PR
  PR --> GF["Grafana · ۱۸ نمودار"]
```

| متریک | معنی |
|---|---|
| `http_request_duration_seconds` | تأخیر هر endpoint، بر اساس `arch`، `route` و `status` |
| `rag_stage_duration_seconds` | زمان هر مرحله: `chunk`، `embed`، `store`، `search`، `cache`، `generate`، `rpc` |
| `rag_llm_ttft_seconds` | زمان تا اولین توکن در پاسخ‌های stream |
| `rag_llm_requests_total` · `rag_llm_tokens_total` · `rag_llm_cost_usd_total` | فراخوانی‌ها، توکن‌ها و هزینه‌ی LLM به تفکیک provider |
| `rag_llm_circuit_state` | وضعیت circuit breaker: ۰ بسته، ۰٫۵ نیمه‌باز، ۱ باز |
| `rag_cache_requests_total` | hit و miss کش معنایی |
| `rag_gateway_rejected_total` | درخواست‌های ردشده (کلید نامعتبر یا محدودیت نرخ) |
| `rag_queue_jobs` · `rag_stream_lag` | عمق صف BullMQ و تأخیر consumer در Kafka |
| `rag_ingest_documents_total` | تعداد اسناد ایندکس‌شده، در صف قرارگرفته یا ناموفق |
| `process_cpu_seconds_total` · `process_resident_memory_bytes` | مصرف CPU و حافظه‌ی هر فرایند |
| `nodejs_eventloop_lag_p99_seconds` | تأخیر event loop، که مسدود شدن فرایند Node را نشان می‌دهد |
