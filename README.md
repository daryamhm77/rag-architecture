# RAG Infra Lab — بررسی معماری‌های زیرساخت هوش مصنوعی

یک سیستم پرسش‌وپاسخ روی اسناد (**RAG**) که با **NestJS و TypeScript** نوشته شده و **با سه معماری مختلف** اجرا می‌شود. هدف، مقایسه‌ی این معماری‌ها با **اندازه‌گیری واقعی** است:

| # | معماری | پورت | توضیح کوتاه |
|---|---|---|---|
| ۱ | **Monolith** | 3001 | همه‌ی مراحل در یک سرویس |
| ۲ | **Event-driven** | 3002 | ایندکس‌سازی از طریق صف Redis/BullMQ و worker های جدا |
| ۳ | **Microservices** | 3003 | API Gateway و سرویس Retrieval که با TCP با هم ارتباط دارند |

همه‌ی ابزارها **رایگان و متن‌باز** هستند و روی سیستم خودتان اجرا می‌شوند: PostgreSQL + pgvector، Qdrant، Redis، Ollama، Prometheus و Grafana.

📐 نمودارها و توضیح معماری‌ها: [docs/architecture.md](docs/architecture.md)
📝 پیش‌نویس گزارش دانشگاه: [docs/report.md](docs/report.md)

---

## پیش‌نیازها

| ابزار | چرا | نصب |
|---|---|---|
| Node.js 22+ | اجرای پروژه | nodejs.org |
| Docker Desktop | پایگاه‌داده‌ها، Redis و مانیتورینگ | docker.com |
| Ollama | اجرای مدل‌ها روی سیستم خودتان، رایگان | ollama.com |

بعد از نصب Ollama، این دو مدل را دانلود کنید (حدود ۳ گیگابایت):

```bash
ollama pull qwen2.5:3b
```

```bash
ollama pull bge-m3
```

- `qwen2.5:3b` مدل زبانی (LLM) است که فارسی را هم پشتیبانی می‌کند.
- `bge-m3` مدل embedding چندزبانه است و فارسی را خوب می‌فهمد.

> اگر سیستم ضعیف است، `qwen2.5:1.5b` را بگیرید و در `.env` مقدار `LLM_MODEL=qwen2.5:1.5b` را بگذارید.

---

## اجرا

### روش ۱: همه‌چیز با Docker (پیشنهادی)

```bash
cp .env.example .env
```

```bash
docker compose up -d --build
```

| آدرس | چیست |
|---|---|
| http://localhost:3001 | رابط کاربری روی معماری Monolith (از بالای صفحه می‌شود معماری را عوض کرد) |
| http://localhost:3000 | داشبورد Grafana → پوشه‌ی *RAG Infra Lab* |
| http://localhost:9090 | Prometheus |
| http://localhost:6333/dashboard | داشبورد Qdrant |

### روش ۲: بدون مدل (حالت آزمایشی)

اگر هنوز Ollama را نصب نکرده‌اید یا فقط می‌خواهید زیرساخت را بسنجید:

```bash
EMBEDDING_PROVIDER=fake LLM_PROVIDER=fake docker compose up -d --build
```

در این حالت، یک embedding ساده‌ی واژه‌محور و یک «LLM ساختگی» که فقط از منابع نقل‌قول می‌کند جای مدل‌ها را می‌گیرند. برای اینکه زمان پاسخ‌گویی LLM هم شبیه‌سازی شود، `FAKE_LLM_DELAY_MS=500` را اضافه کنید.

### روش ۳: حالت توسعه (Node روی سیستم، زیرساخت در Docker)

```bash
npm install
```

```bash
npm run infra:host
```

```bash
npm run start:all
```

دستور `start:all` هر پنج فرایند را کنار هم اجرا می‌کند: monolith، queue، worker، gateway و retrieval.

---

## API

همه‌ی معماری‌ها دقیقاً همین API را دارند:

| متد | مسیر | بدنه | توضیح |
|---|---|---|---|
| `POST` | `/documents` | فایل (`multipart`، فیلد `file`) یا `{"title","text"}` | ایندکس سند. پاسخ `201` یعنی ایندکس شد و `202` یعنی در صف رفت |
| `GET` | `/jobs/:id` | — | وضعیت کار در صف (فقط معماری Event-driven) |
| `POST` | `/search` | `{"query","topK"?}` | فقط بازیابی، بدون LLM |
| `POST` | `/ask` | `{"question","topK"?}` | پاسخ کامل RAG همراه با منابع و زمان هر مرحله |
| `GET` | `/stats` | — | تعداد chunk های ایندکس‌شده |
| `DELETE` | `/documents` | — | پاک کردن همه‌ی اسناد همین معماری |
| `GET` | `/health` · `/metrics` | — | وضعیت سرویس و متریک‌های Prometheus |

مثال:

```bash
curl -X POST localhost:3001/documents -F "file=@docs/sample/02-deployment-architectures.md"
```

```bash
curl -X POST localhost:3001/ask -H 'content-type: application/json' -d '{"question":"معماری میکروسرویس چه معایبی دارد؟"}'
```

---

## سنجش و مقایسه (Benchmark)

```bash
npm run smoke
```

```bash
npm run bench
```

- `smoke` بررسی می‌کند هر سه معماری درست کار می‌کنند.
- `bench` برای هر معماری این کارها را انجام می‌دهد: پاک کردن داده‌ها، ایندکس هم‌زمان اسناد نمونه، تست بار روی `/search` و تست بار روی `/ask`.

خروجی‌ها:

- `results/latest.md`: جدول آماده برای گزارش
- `results/latest.html`: نمودارهای مقایسه‌ای (در مرورگر باز کنید)
- `results/bench-*.json`: داده‌ی خام

تنظیمات قابل تغییر:

```bash
npm run bench -- --duration=30 --connections=20 --ask-connections=2 --copies=5 --targets=monolith,queue
```

در زمان اجرای bench، داشبورد Grafana را باز نگه دارید و از آن اسکرین‌شات بگیرید.

---

## آزمایش‌های پیشنهادی برای گزارش

| آزمایش | چه چیزی را تغییر دهید | سؤال پژوهشی |
|---|---|---|
| ۱. مقایسه‌ی سه معماری | تنظیمات پیش‌فرض و `npm run bench` | کدام معماری در ایندکس، جست‌وجو و پاسخ بهتر است؟ |
| ۲. pgvector در برابر Qdrant | `VECTOR_STORE=qdrant` در `.env`، سپس `docker compose up -d` | پایگاه‌داده‌ی اختصاصی برداری چقدر سریع‌تر است؟ |
| ۳. مقیاس‌پذیری worker ها | `WORKER_REPLICAS=1` و بعد `4`، و `--copies=10` | افزایش worker ها زمان ایندکس را چقدر کم می‌کند؟ |
| ۴. سهم LLM از تأخیر | `/search` در برابر `/ask`، یا `LLM_PROVIDER=fake` | گلوگاه اصلی زیرساخت است یا مدل؟ |
| ۵. محلی در برابر ابری (اختیاری) | `LLM_BASE_URL` و `LLM_API_KEY` یک سرویس ابری سازگار با OpenAI | هزینه، تأخیر و حریم خصوصی چه تفاوتی دارند؟ |

---

## ساختار پروژه

```
src/
├── main.ts                 # API — با --arch=monolith|queue|microservice
├── worker.main.ts          # worker صف (معماری ۲)
├── retrieval.main.ts       # سرویس retrieval (معماری ۳)
├── config.ts               # همه‌ی تنظیمات از env
├── api/
│   ├── rag.controller.ts   # API مشترک هر سه معماری
│   └── gateways/           # local · queue · remote — تفاوت معماری‌ها اینجاست
├── rag/
│   ├── rag.service.ts      # chunk → embed → store / search
│   ├── chunker.ts          # تقسیم متن (فارسی و انگلیسی)
│   ├── embeddings/  llm/   # Ollama / سرویس ابری / fake
│   └── vector-store/       # pgvector · qdrant · memory
├── worker/  retrieval/     # فرایندهای جانبی
└── common/                 # متریک‌ها، خطاها، health
public/index.html           # رابط کاربری
scripts/bench.mjs           # تست بار و تولید گزارش
infra/                      # Prometheus و Grafana
docs/sample/                # اسناد نمونه‌ی فارسی
```

## تست

```bash
npm test
```
