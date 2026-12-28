# RAG Infra Lab — بررسی معماری‌های زیرساخت هوش مصنوعی

یک سیستم پرسش‌وپاسخ روی اسناد (**RAG**) که با **NestJS و TypeScript** نوشته شده و **با هفت معماری مختلف** اجرا می‌شود. هدف، مقایسه‌ی این معماری‌ها با **اندازه‌گیری واقعی** است: سرعت، مقیاس‌پذیری، هزینه و کیفیت پاسخ.

| # | معماری | پورت | توضیح کوتاه |
|---|---|---|---|
| ۱ | **Monolith** | 3001 | همه‌ی مراحل در یک سرویس |
| ۲ | **Event-driven: صف (BullMQ)** | 3002 | ایندکس‌سازی در صف Redis و worker های جدا |
| ۳ | **Event-driven: جریان رویداد (Kafka)** | 3006 | ایندکس‌سازی با Kafka (Redpanda) و consumer group |
| ۴ | **Microservices: TCP** | 3003 | API Gateway و سرویس Retrieval با TCP |
| ۵ | **Microservices: gRPC** | 3007 | همان، با gRPC و قرارداد `proto` |
| ۶ | **Edge AI** | مرورگر | کل RAG داخل مرورگر، بدون سرور (WebGPU) |
| ۷ | **Hybrid (ابر + محلی)** | هر کدام | جست‌وجو محلی، تولید پاسخ با مدل ابری، و جایگزینی خودکار با مدل محلی |

لایه‌ی مشترک همه‌ی معماری‌ها:

- **AI Gateway:** کلید API، محدودیت نرخ، circuit breaker، جایگزینی خودکار مدل (fallback) و محاسبه‌ی هزینه‌ی توکن
- **کش معنایی:** سؤال‌های مشابه بدون فراخوانی LLM جواب می‌گیرند
- **Streaming:** پاسخ توکن‌به‌توکن (SSE) و اندازه‌گیری زمان تا اولین توکن (TTFT)
- **ارزیابی کیفیت:** Recall@k، MRR و وفاداری پاسخ به منابع

همه‌ی ابزارها **رایگان و متن‌باز** هستند و روی لپ‌تاپ اجرا می‌شوند.

📐 معماری‌ها و نمودارها: [docs/architecture.md](docs/architecture.md)
📝 پیش‌نویس گزارش دانشگاه: [docs/report.md](docs/report.md)
🌍 ترجمه‌ها: [Türkçe](docs/tr/README.md) · [Deutsch](docs/de/README.md)

---

## پیش‌نیازها

| ابزار | چرا | نصب |
|---|---|---|
| Node.js 22+ | اجرای پروژه | nodejs.org |
| Docker Desktop | پایگاه‌داده‌ها، Redis، Kafka و مانیتورینگ | docker.com |
| Ollama | اجرای مدل‌ها روی سیستم خودتان، رایگان | ollama.com |

بعد از نصب Ollama، این دو مدل را دانلود کنید (حدود ۳ گیگابایت):

```bash
ollama pull qwen2.5:3b
```

```bash
ollama pull bge-m3
```

- `qwen2.5:3b` مدل زبانی (LLM) است و فارسی را هم پشتیبانی می‌کند.
- `bge-m3` مدل embedding چندزبانه است و فارسی را خوب می‌فهمد.

> اگر لپ‌تاپ ضعیف است، `qwen2.5:1.5b` را بگیرید و در `.env` مقدار `LLM_MODEL=qwen2.5:1.5b` را بگذارید.

---

## اجرا

ابتدا فایل تنظیمات را بسازید:

```bash
cp .env.example .env
```

### روش ۱: Docker (پیشنهادی)

Docker Compose با **profile** کار می‌کند، تا فقط چیزی اجرا شود که لازم دارید:

| دستور | چه چیزی اجرا می‌شود | حافظه‌ی تقریبی |
|---|---|---|
| `docker compose up -d --build` | پایه: Monolith، صف BullMQ، Microservices (TCP)، PostgreSQL و Redis | ~۲ گیگ |
| `docker compose --profile stream up -d` | به‌علاوه‌ی Kafka (Redpanda) و worker آن | +۱ گیگ |
| `docker compose --profile grpc up -d` | به‌علاوه‌ی gateway با gRPC | +۰٫۴ گیگ |
| `docker compose --profile monitoring up -d` | به‌علاوه‌ی Prometheus و Grafana | +۰٫۵ گیگ |
| `docker compose --profile qdrant up -d` | به‌علاوه‌ی Qdrant (سپس `VECTOR_STORE=qdrant`) | +۰٫۵ گیگ |
| `docker compose --profile full up -d --build` | همه‌چیز | ~۴ گیگ |
| `docker compose --profile full down` | توقف همه‌چیز (داده‌ها می‌مانند) | — |

| آدرس | چیست |
|---|---|
| http://localhost:3001 | داشبورد اصلی (هر معماری را می‌شود از بالای صفحه انتخاب کرد) |
| http://localhost:3000 | Grafana → پوشه‌ی *RAG Infra Lab* (profile `monitoring`) |
| http://localhost:9090 | Prometheus (profile `monitoring`) |

### روش ۲: بدون مدل (حالت آزمایشی)

اگر هنوز Ollama را نصب نکرده‌اید یا فقط می‌خواهید زیرساخت را بسنجید:

```bash
EMBEDDING_PROVIDER=fake LLM_PROVIDER=fake docker compose up -d --build
```

یک embedding ساده‌ی واژه‌محور و یک «LLM ساختگی» که از منابع نقل‌قول می‌کند جای مدل‌ها را می‌گیرند. برای شبیه‌سازی زمان تولید پاسخ، `FAKE_LLM_DELAY_MS=500` و `FAKE_LLM_TOKEN_DELAY_MS=20` را اضافه کنید.

### روش ۳: حالت توسعه (Node روی سیستم، زیرساخت در Docker)

```bash
npm install
```

```bash
npm run infra:up
```

```bash
npm run start:core
```

- `start:core` پنج فرایند معماری‌های پایه را اجرا می‌کند.
- `start:all` همه‌ی هشت فرایند را اجرا می‌کند و به Kafka نیاز دارد (`docker compose --profile stream up -d redpanda`).
- برای Grafana در این حالت: `npm run infra:host`.

### معماری Hybrid

خطوط فایل [`.env.hybrid.example`](.env.hybrid.example) را در `.env` بگذارید و کلید یک سرویس ابری رایگان، مثل Groq یا OpenRouter، را وارد کنید. جست‌وجو محلی می‌ماند، پاسخ را مدل ابری می‌سازد، و اگر سرویس ابری خطا بدهد یا قطع شود، circuit breaker درخواست‌ها را خودکار به مدل محلی می‌فرستد.

---

## داشبورد

داشبورد روی هر سرویس باز می‌شود (مثلاً http://localhost:3001) و این تب‌ها را دارد:

| تب | چه کاری می‌کند |
|---|---|
| گفت‌وگو | پرسش با پاسخ توکن‌به‌توکن، زمان هر مرحله، منابع، هزینه و وضعیت کش |
| مسابقه‌ی معماری‌ها | یک سؤال هم‌زمان به همه‌ی معماری‌های در حال اجرا، با نمایش زنده‌ی سرعت هر کدام |
| اسناد | آپلود فایل، بارگذاری اسناد نمونه و پاک کردن داده‌ها |
| Edge AI | اجرای کل RAG داخل مرورگر و ثبت نتیجه برای مقایسه |
| AI Gateway | وضعیت provider ها و circuit breaker، توکن‌ها، هزینه، کش و تست محدودیت نرخ |
| نتایج | نمودارهای benchmark، ارزیابی کیفیت و Edge AI |

**Edge AI:** دفعه‌ی اول حدود ۵۰۰ مگابایت مدل دانلود می‌شود و در مرورگر cache می‌ماند. مدل‌ها فقط با دکمه‌ی «بارگذاری مدل‌ها» بار می‌شوند و با «آزاد کردن حافظه» از حافظه پاک می‌شوند.

---

## API

همه‌ی معماری‌ها دقیقاً همین API را دارند:

| متد | مسیر | بدنه | توضیح |
|---|---|---|---|
| `POST` | `/documents` | فایل (`multipart`، فیلد `file`) یا `{"title","text","chunking"?}` | ایندکس سند. پاسخ `201` یعنی ایندکس شد و `202` یعنی در صف رفت |
| `GET` | `/jobs/:id` | — | وضعیت کار در صف (معماری‌های Event-driven) |
| `POST` | `/search` | `{"query","topK"?}` | فقط بازیابی، بدون LLM |
| `POST` | `/ask` | `{"question","topK"?,"cache"?}` | پاسخ کامل همراه با منابع، زمان هر مرحله، توکن و هزینه |
| `POST` | `/ask/stream` | مثل `/ask` | همان پاسخ، توکن‌به‌توکن (Server-Sent Events) |
| `GET` | `/stats` | — | تعداد chunk های ایندکس‌شده |
| `DELETE` | `/documents` | — | پاک کردن همه‌ی اسناد همین معماری |
| `GET` | `/gateway/status` | — | provider ها، circuit breaker، هزینه، کش و محدودیت نرخ |
| `DELETE` | `/gateway/cache` | — | پاک کردن کش معنایی |
| `GET` | `/health` · `/metrics` | — | وضعیت سرویس و متریک‌های Prometheus (بدون نیاز به کلید) |

اگر `API_KEYS` تنظیم شده باشد، هر درخواست باید هدر `x-api-key` یا `Authorization: Bearer` داشته باشد.

مثال:

```bash
curl -X POST localhost:3001/documents -F "file=@docs/sample/02-deployment-architectures.md"
```

```bash
curl -N -X POST localhost:3001/ask/stream -H 'content-type: application/json' -d '{"question":"معماری میکروسرویس چه معایبی دارد؟"}'
```

---

## سنجش و مقایسه

| دستور | کار |
|---|---|
| `npm run smoke` | بررسی می‌کند همه‌ی معماری‌های در حال اجرا درست کار می‌کنند |
| `npm run bench` | تست بار روی هر معماری در حال اجرا |
| `npm run eval` | ارزیابی کیفیت بازیابی و پاسخ |

**`bench`** برای هر معماری این مراحل را اجرا می‌کند: پاک کردن داده‌ها، ایندکس هم‌زمان اسناد، تست بار `/search`، تست بار `/ask` بدون کش، و تست بار `/ask` با کش. خروجی آن `results/latest.md` (جدول)، `results/latest.html` (نمودار) و `results/latest.json` است. معماری‌هایی که اجرا نشده‌اند خودکار رد می‌شوند.

```bash
npm run bench -- --duration=30 --connections=20 --ask-connections=2 --copies=5 --targets=monolith,queue
```

**`eval`** با ۲۴ سؤال در [docs/eval/dataset.json](docs/eval/dataset.json) و برای چند اندازه‌ی chunk این‌ها را می‌سنجد: Recall@1/3/5 و MRR (آیا سند درست پیدا شد؟)، پوشش کلیدواژه‌ها، و وفاداری و مرتبط بودن پاسخ که یک LLM محلی به آن‌ها از ۱ تا ۵ نمره می‌دهد. خروجی در `results/eval-latest.md` ذخیره می‌شود.

```bash
npm run eval -- --chunk-sizes=300,800,1500
```

برای اجرای سریع‌تر، `--no-judge` (بدون داور LLM) یا `--no-answers` (فقط بازیابی) را اضافه کنید.

---

## آزمایش‌های پیشنهادی برای گزارش

| آزمایش | چه چیزی را تغییر دهید | سؤال پژوهشی |
|---|---|---|
| ۱. مقایسه‌ی معماری‌ها | `docker compose --profile full up -d`، سپس `npm run bench` | کدام معماری در ایندکس، جست‌وجو و پاسخ بهتر است؟ |
| ۲. BullMQ در برابر Kafka | مقایسه‌ی ردیف‌های صف و جریان رویداد | صف کار و جریان رویداد چه تفاوتی در تأخیر و توان دارند؟ |
| ۳. TCP در برابر gRPC | مقایسه‌ی ردیف‌های Microservices | هزینه‌ی قرارداد نوع‌دار و HTTP/2 چقدر است؟ |
| ۴. pgvector در برابر Qdrant | `VECTOR_STORE=qdrant` و profile `qdrant` | پایگاه‌داده‌ی اختصاصی برداری چقدر سریع‌تر است؟ |
| ۵. مقیاس worker ها | `WORKER_REPLICAS=1` و بعد `3`، با `--copies=10` | افزایش worker ها زمان ایندکس را چقدر کم می‌کند؟ |
| ۶. اثر کش معنایی | ردیف‌های `/ask` با و بدون کش | کش چقدر تأخیر و هزینه را کم می‌کند؟ |
| ۷. Edge در برابر سرور | تب Edge AI → «سنجش»، سپس `npm run bench` | اجرا روی دستگاه کاربر چه هزینه و سرعتی دارد؟ |
| ۸. Hybrid و تحمل خطا | `.env.hybrid.example`، و قطع اینترنت در میانه‌ی کار | fallback چقدر سریع عمل می‌کند و هزینه چقدر است؟ |
| ۹. کیفیت در برابر اندازه‌ی chunk | `npm run eval -- --chunk-sizes=300,800,1500` | اندازه‌ی chunk چه اثری روی Recall و وفاداری دارد؟ |

---

## مصرف انرژی لپ‌تاپ

- فقط profile هایی را اجرا کنید که لازم دارید، و بعد از کار `docker compose --profile full down` را بزنید.
- هر کانتینر سقف حافظه و CPU دارد. Prometheus هر ۱۵ ثانیه یک بار داده جمع می‌کند.
- داشبورد وقتی تب مرورگر پنهان است هیچ درخواستی نمی‌فرستد.
- `bench` به‌طور پیش‌فرض کوتاه است (۱۰ ثانیه برای هر مرحله).
- مدل‌های Edge AI فقط با دکمه بار می‌شوند. بعد از کار «آزاد کردن حافظه» را بزنید.
- برای تست بدون مدل، حالت `fake` تقریباً هیچ بار پردازشی ندارد.

---

## ساختار پروژه

```
src/
├── main.ts                 # API — با --arch=monolith|queue|stream|microservice|grpc
├── worker.main.ts          # worker صف BullMQ
├── stream-worker.main.ts   # consumer گروه Kafka
├── retrieval.main.ts       # سرویس Retrieval (TCP و gRPC)
├── config.ts               # همه‌ی تنظیمات از env
├── api/
│   ├── rag.controller.ts   # API مشترک همه‌ی معماری‌ها، شامل SSE
│   ├── ask-pipeline.ts     # embed → کش → جست‌وجو → LLM
│   ├── semantic-cache.ts   # کش معنایی
│   ├── gateway.guard.ts    # کلید API و محدودیت نرخ
│   └── ports/              # local · queue · stream · tcp · grpc — تفاوت معماری‌ها اینجاست
├── rag/
│   ├── rag.service.ts      # chunk → embed → store / search
│   ├── chunker.ts          # تقسیم متن؛ در مرورگر هم استفاده می‌شود
│   ├── llm/                # router، circuit breaker، provider ها و prompt
│   ├── embeddings/         # Ollama / سرویس ابری / fake
│   └── vector-store/       # pgvector · qdrant · memory
├── stream/  worker/  retrieval/
└── common/                 # متریک‌ها، خطاها، health
proto/retrieval.proto       # قرارداد gRPC
web/                        # داشبورد React و Edge AI (Transformers.js)
scripts/                    # bench · eval · smoke
infra/                      # Prometheus و Grafana
docs/                       # معماری، گزارش، اسناد نمونه و مجموعه‌ی ارزیابی
```

## تست

```bash
npm test
```

```bash
npm run typecheck
```
