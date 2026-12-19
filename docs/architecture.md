# معماری‌ها

هر سه معماری **یک API یکسان** دارند (`POST /documents`، `POST /search`، `POST /ask`) و **یک کد RAG یکسان** (`RagService`) را اجرا می‌کنند. تنها تفاوت، **محل اجرای** هر مرحله و **نحوه‌ی ارتباط** اجزا است. به همین دلیل، هر تفاوتی که در نتایج دیده شود، از خود معماری می‌آید.

## خط لوله‌ی RAG (مشترک)

```mermaid
flowchart LR
  subgraph Ingest["ایندکس‌سازی"]
    A[سند: txt / md / pdf] --> B[تبدیل به متن] --> C[تقسیم به chunk] --> D[Embedding] --> E[(پایگاه‌داده‌ی برداری)]
  end
  subgraph Query["پاسخ‌گویی"]
    Q[سؤال] --> QE[Embedding سؤال] --> S[جست‌وجوی شباهت HNSW] --> P[ساخت prompt با منابع] --> L[LLM] --> R[پاسخ + ارجاع]
  end
  E -.-> S
```

## ۱. Monolith — پورت 3001

```mermaid
flowchart LR
  U[کاربر] -->|HTTP| M["NestJS (یک فرایند)<br/>Parse · Chunk · Embed · Search · LLM"]
  M --> V[(pgvector / Qdrant)]
  M --> O[Ollama]
```

- **کد:** `LocalRagGateway` در `src/api/gateways/local.gateway.ts`
- آپلود تا پایان ایندکس‌سازی منتظر می‌ماند (پاسخ `201`).
- ساده‌ترین حالت است و سربار شبکه‌ی داخلی ندارد. اما چون Node تک‌نخی است، یک فایل سنگین بقیه‌ی درخواست‌ها را هم کند می‌کند.

## ۲. Event-driven (صف) — پورت 3002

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

- **کد:** `QueueRagGateway` و `src/worker/ingest.processor.ts`
- آپلود فوراً با `202` و یک `jobId` برمی‌گردد. پردازش در worker انجام می‌شود و اگر خطا رخ دهد، کار تا ۳ بار با backoff دوباره تلاش می‌شود.
- تعداد worker ها با `WORKER_REPLICAS` و موازی‌سازی هر worker با `WORKER_CONCURRENCY` قابل تنظیم است.
- حالت `memory` برای این معماری کار نمی‌کند، چون API و worker دو فرایند جدا هستند و حافظه‌ی مشترک ندارند.

## ۳. Microservices — پورت 3003 (gateway) و 3005 (retrieval)

```mermaid
flowchart LR
  U[کاربر] -->|HTTP| G["API Gateway<br/>تولید پاسخ با LLM"]
  G -->|"TCP · rag.search / rag.ingest"| RS["Retrieval Service<br/>Embed · Vector DB"]
  RS --> V[(pgvector / Qdrant)]
  RS --> OE[Ollama embeddings]
  G --> OL[Ollama LLM]
```

- **کد:** `RemoteRagGateway` در `src/api/gateways/remote.gateway.ts` و `src/retrieval/`
- مسئولیت‌ها جدا شده‌اند: سرویس retrieval مالک داده و مدل embedding است و gateway مالک LLM.
- هر تماس شبکه‌ای به‌عنوان مرحله‌ی `rpc` اندازه‌گیری می‌شود، تا سربار شبکه در Grafana دیده شود.

## اجزای قابل تعویض (برای آزمایش‌های بیشتر)

| بخش | گزینه‌ها | متغیر محیطی |
|---|---|---|
| پایگاه‌داده‌ی برداری | `pgvector` (داخل PostgreSQL)، `qdrant` (پایگاه‌داده‌ی اختصاصی)، `memory` | `VECTOR_STORE` |
| مدل embedding | هر API سازگار با OpenAI (پیش‌فرض: Ollama + `bge-m3`)، یا `fake` | `EMBEDDING_*` |
| LLM | Ollama محلی، یک سرویس ابری سازگار با OpenAI، یا `fake` | `LLM_*` |

## پایش (Observability)

```mermaid
flowchart LR
  P1[monolith /metrics] --> PR[Prometheus]
  P2[queue-api /metrics] --> PR
  P3[workers /metrics] --> PR
  P4[gateway /metrics] --> PR
  P5[retrieval /metrics] --> PR
  PR --> GF[Grafana dashboard]
```

| متریک | معنی |
|---|---|
| `http_request_duration_seconds` | تأخیر هر endpoint، بر اساس `arch`، `route` و `status` |
| `rag_stage_duration_seconds` | زمان هر مرحله: `chunk`، `embed`، `store`، `search`، `generate`، `rpc` |
| `rag_ingest_documents_total` | تعداد اسناد ایندکس‌شده، در صف قرارگرفته یا ناموفق |
| `rag_queue_jobs` | عمق صف به تفکیک وضعیت (waiting، active، ...) |
| `process_cpu_seconds_total`، `process_resident_memory_bytes` | مصرف CPU و حافظه‌ی هر فرایند |
| `nodejs_eventloop_lag_p99_seconds` | تأخیر event loop، که مسدود شدن فرایند Node را نشان می‌دهد |
