# RAG Infra Lab — Yapay Zekâ Altyapı Mimarilerinin İncelenmesi

🌍 [فارسی](../../README.md) · **Türkçe** · [Deutsch](../de/README.md)

**NestJS ve TypeScript** ile yazılmış, belgeler üzerinde soru-cevap yapan bir **RAG** (Retrieval-Augmented Generation) sistemi. Aynı sistem **yedi farklı mimariyle** çalışır. Amaç, bu mimarileri **gerçek ölçümlerle** karşılaştırmaktır: hız, ölçeklenebilirlik, maliyet ve yanıt kalitesi.

| # | Mimari | Port | Kısa açıklama |
|---|---|---|---|
| 1 | **Monolith** | 3001 | Tüm adımlar tek bir serviste |
| 2 | **Olay güdümlü: iş kuyruğu (BullMQ)** | 3002 | İndeksleme Redis kuyruğu ve ayrı worker'larla |
| 3 | **Olay güdümlü: olay akışı (Kafka)** | 3006 | İndeksleme Kafka (Redpanda) ve consumer group ile |
| 4 | **Mikroservisler: TCP** | 3003 | API Gateway ve Retrieval servisi, TCP üzerinden |
| 5 | **Mikroservisler: gRPC** | 3007 | Aynısı, gRPC ve `proto` sözleşmesiyle |
| 6 | **Edge AI** | Tarayıcı | Tüm RAG tarayıcıda, sunucusuz (WebGPU) |
| 7 | **Hibrit (bulut + yerel)** | Herhangi biri | Arama yerel, yanıt bulut modelinde, hata olursa otomatik olarak yerel modele geçiş |

Tüm mimarilerin ortak katmanı:

- **AI Gateway:** API anahtarı, hız sınırı (rate limit), circuit breaker, otomatik model yedeği (fallback) ve token maliyeti hesabı
- **Anlamsal önbellek (semantic cache):** Benzer sorular LLM çağrılmadan yanıtlanır
- **Streaming:** Token token yanıt (SSE) ve ilk token'a kadar geçen sürenin (TTFT) ölçümü
- **Kalite değerlendirmesi:** Recall@k, MRR ve yanıtın kaynaklara sadakati

Tüm araçlar **ücretsiz ve açık kaynaklıdır** ve bir dizüstü bilgisayarda çalışır.

📐 Mimariler ve diyagramlar: [architecture.md](architecture.md)
📝 Üniversite raporu taslağı: [report.md](report.md)

---

## Gereksinimler

| Araç | Neden | Kurulum |
|---|---|---|
| Node.js 22+ | Projeyi çalıştırmak | nodejs.org |
| Docker Desktop | Veritabanları, Redis, Kafka ve izleme | docker.com |
| Ollama | Modelleri kendi bilgisayarınızda ücretsiz çalıştırmak | ollama.com |

Ollama'yı kurduktan sonra şu iki modeli indirin (yaklaşık 3 GB):

```bash
ollama pull qwen2.5:3b
```

```bash
ollama pull bge-m3
```

- `qwen2.5:3b` dil modelidir (LLM) ve Farsça ile Türkçeyi de destekler.
- `bge-m3` çok dilli bir embedding modelidir.

> Bilgisayarınız zayıfsa `qwen2.5:1.5b` modelini indirin ve `.env` dosyasında `LLM_MODEL=qwen2.5:1.5b` ayarlayın.

---

## Çalıştırma

Önce ayar dosyasını oluşturun:

```bash
cp .env.example .env
```

### Yöntem 1: Docker (önerilen)

Docker Compose **profillerle** çalışır, böylece yalnızca ihtiyacınız olan şey çalışır:

| Komut | Ne çalışır | Yaklaşık bellek |
|---|---|---|
| `docker compose up -d --build` | Temel: Monolith, BullMQ kuyruğu, Mikroservisler (TCP), PostgreSQL ve Redis | ~2 GB |
| `docker compose --profile stream up -d` | Ek olarak Kafka (Redpanda) ve worker'ı | +1 GB |
| `docker compose --profile grpc up -d` | Ek olarak gRPC gateway | +0,4 GB |
| `docker compose --profile monitoring up -d` | Ek olarak Prometheus ve Grafana | +0,5 GB |
| `docker compose --profile qdrant up -d` | Ek olarak Qdrant (ardından `VECTOR_STORE=qdrant`) | +0,5 GB |
| `docker compose --profile full up -d --build` | Her şey | ~4 GB |
| `docker compose --profile full down` | Her şeyi durdurur (veriler kalır) | — |

| Adres | Nedir |
|---|---|
| http://localhost:3001 | Ana panel (mimari sayfanın üstünden seçilir) |
| http://localhost:3000 | Grafana → *RAG Infra Lab* klasörü (`monitoring` profili) |
| http://localhost:9090 | Prometheus (`monitoring` profili) |

### Yöntem 2: Model olmadan (deneme modu)

Ollama henüz kurulu değilse veya yalnızca altyapıyı ölçmek istiyorsanız:

```bash
EMBEDDING_PROVIDER=fake LLM_PROVIDER=fake docker compose up -d --build
```

Modellerin yerini basit, kelime tabanlı bir embedding ve kaynaklardan alıntı yapan "sahte bir LLM" alır. Yanıt üretim süresini taklit etmek için `FAKE_LLM_DELAY_MS=500` ve `FAKE_LLM_TOKEN_DELAY_MS=20` ekleyin.

### Yöntem 3: Geliştirme modu (Node bilgisayarda, altyapı Docker'da)

```bash
npm install
```

```bash
npm run infra:up
```

```bash
npm run start:core
```

- `start:core`, temel mimarilerin beş sürecini çalıştırır.
- `start:all` sekiz sürecin hepsini çalıştırır ve Kafka gerektirir (`docker compose --profile stream up -d redpanda`).
- Bu modda Grafana için: `npm run infra:host`.

### Hibrit mimari

[`.env.hybrid.example`](../../.env.hybrid.example) dosyasındaki satırları `.env` dosyasına ekleyin ve Groq veya OpenRouter gibi ücretsiz bir bulut servisinin anahtarını girin. Arama yerel kalır, yanıtı bulut modeli üretir. Bulut servisi hata verirse veya erişilemezse, circuit breaker istekleri otomatik olarak yerel modele yönlendirir.

---

## Panel

Panel her serviste açılır (ör. http://localhost:3001) ve şu sekmeleri içerir:

| Sekme | Ne yapar |
|---|---|
| Sohbet | Token token yanıt, adım süreleri, kaynaklar, maliyet ve önbellek durumu |
| Mimari yarışı | Aynı soruyu çalışan tüm mimarilere aynı anda gönderir, hızları canlı gösterir |
| Belgeler | Dosya yükleme, örnek belgeleri yükleme ve verileri silme |
| Edge AI | Tüm RAG'i tarayıcıda çalıştırır ve sonucu karşılaştırma için kaydeder |
| AI Gateway | Sağlayıcılar, circuit breaker, token'lar, maliyet, önbellek ve hız sınırı testi |
| Sonuçlar | Benchmark, kalite değerlendirmesi ve Edge AI grafikleri |

**Edge AI:** İlk seferde yaklaşık 500 MB model indirilir ve tarayıcıda önbelleğe alınır. Modeller yalnızca "Modelleri yükle" düğmesiyle yüklenir ve "Belleği boşalt" düğmesiyle bellekten kaldırılır.

---

## API

Tüm mimariler tam olarak aynı API'ye sahiptir:

| Metot | Yol | Gövde | Açıklama |
|---|---|---|---|
| `POST` | `/documents` | Dosya (`multipart`, `file` alanı) veya `{"title","text","chunking"?}` | Belgeyi indeksler. `201` indekslendi, `202` kuyruğa alındı demektir |
| `GET` | `/jobs/:id` | — | Kuyruktaki işin durumu (olay güdümlü mimariler) |
| `POST` | `/search` | `{"query","topK"?}` | Yalnızca arama, LLM yok |
| `POST` | `/ask` | `{"question","topK"?,"cache"?}` | Kaynaklar, adım süreleri, token ve maliyetle birlikte tam yanıt |
| `POST` | `/ask/stream` | `/ask` ile aynı | Aynı yanıt, token token (Server-Sent Events) |
| `GET` | `/stats` | — | İndekslenmiş chunk sayısı |
| `DELETE` | `/documents` | — | Bu mimarinin tüm belgelerini siler |
| `GET` | `/gateway/status` | — | Sağlayıcılar, circuit breaker, maliyet, önbellek ve hız sınırı |
| `DELETE` | `/gateway/cache` | — | Anlamsal önbelleği temizler |
| `GET` | `/health` · `/metrics` | — | Servis durumu ve Prometheus metrikleri (anahtar gerekmez) |

`API_KEYS` ayarlanmışsa her istekte `x-api-key` veya `Authorization: Bearer` başlığı bulunmalıdır.

Örnek:

```bash
curl -X POST localhost:3001/documents -F "file=@docs/sample/02-deployment-architectures.md"
```

```bash
curl -N -X POST localhost:3001/ask/stream -H 'content-type: application/json' -d '{"question":"What are the drawbacks of microservices?"}'
```

---

## Ölçüm ve karşılaştırma

| Komut | İş |
|---|---|
| `npm run smoke` | Çalışan tüm mimarilerin doğru çalıştığını kontrol eder |
| `npm run bench` | Çalışan her mimaride yük testi |
| `npm run eval` | Arama ve yanıt kalitesinin değerlendirilmesi |

**`bench`**, her mimari için şu adımları çalıştırır: verileri silme, belgeleri eşzamanlı indeksleme, `/search` yük testi, önbelleksiz `/ask` yük testi ve önbellekli `/ask` yük testi. Çıktılar `results/latest.md` (tablo), `results/latest.html` (grafik) ve `results/latest.json` dosyalarıdır. Çalışmayan mimariler otomatik olarak atlanır.

```bash
npm run bench -- --duration=30 --connections=20 --ask-connections=2 --copies=5 --targets=monolith,queue
```

**`eval`**, [docs/eval/dataset.json](../eval/dataset.json) içindeki 24 soruyla ve birkaç chunk boyutu için şunları ölçer: Recall@1/3/5 ve MRR (doğru belge bulundu mu?), anahtar kelime kapsamı, ve yerel bir LLM'in 1–5 arası puanladığı sadakat ve ilgililik. Çıktı `results/eval-latest.md` dosyasına yazılır.

```bash
npm run eval -- --chunk-sizes=300,800,1500
```

Daha hızlı çalıştırmak için `--no-judge` (LLM hakemi olmadan) veya `--no-answers` (yalnızca arama) ekleyin.

---

## Rapor için önerilen deneyler

| Deney | Ne değiştirilir | Araştırma sorusu |
|---|---|---|
| 1. Mimarilerin karşılaştırılması | `docker compose --profile full up -d`, ardından `npm run bench` | İndeksleme, arama ve yanıtta hangi mimari daha iyi? |
| 2. BullMQ ve Kafka | Kuyruk ve olay akışı satırlarını karşılaştırın | İş kuyruğu ile olay akışı gecikme ve verimde nasıl farklı? |
| 3. TCP ve gRPC | Mikroservis satırlarını karşılaştırın | Tipli sözleşme ve HTTP/2'nin maliyeti nedir? |
| 4. pgvector ve Qdrant | `VECTOR_STORE=qdrant` ve `qdrant` profili | Özel vektör veritabanı ne kadar daha hızlı? |
| 5. Worker ölçeklemesi | `WORKER_REPLICAS=1`, sonra `3`, `--copies=10` ile | Worker sayısını artırmak indeksleme süresini ne kadar kısaltır? |
| 6. Anlamsal önbelleğin etkisi | Önbellekli ve önbelleksiz `/ask` satırları | Önbellek gecikmeyi ve maliyeti ne kadar azaltır? |
| 7. Edge ve sunucu | Edge AI sekmesi → "Ölçüm", ardından `npm run bench` | Kullanıcı cihazında çalıştırmanın maliyeti ve hızı nedir? |
| 8. Hibrit ve hata toleransı | `.env.hybrid.example`, iş sırasında interneti kesin | Fallback ne kadar hızlı devreye girer, maliyet nedir? |
| 9. Kalite ve chunk boyutu | `npm run eval -- --chunk-sizes=300,800,1500` | Chunk boyutu Recall ve sadakati nasıl etkiler? |

---

## Dizüstü bilgisayarda enerji tüketimi

- Yalnızca ihtiyacınız olan profilleri çalıştırın. İş bitince `docker compose --profile full down` komutunu çalıştırın.
- Her konteynerin bellek ve CPU sınırı vardır. Prometheus 15 saniyede bir veri toplar.
- Tarayıcı sekmesi gizliyken panel hiç istek göndermez.
- `bench` varsayılan olarak kısadır (her aşama için 10 saniye).
- Edge AI modelleri yalnızca düğmeyle yüklenir. İş bitince "Belleği boşalt" düğmesine basın.
- Modelsiz test için `fake` modu neredeyse hiç işlem yükü oluşturmaz.

---

## Proje yapısı

```
src/
├── main.ts                 # API — --arch=monolith|queue|stream|microservice|grpc
├── worker.main.ts          # BullMQ kuyruk worker'ı
├── stream-worker.main.ts   # Kafka consumer group
├── retrieval.main.ts       # Retrieval servisi (TCP ve gRPC)
├── config.ts               # Tüm ayarlar env'den
├── api/
│   ├── rag.controller.ts   # Tüm mimarilerin ortak API'si, SSE dahil
│   ├── ask-pipeline.ts     # embed → önbellek → arama → LLM
│   ├── semantic-cache.ts   # Anlamsal önbellek
│   ├── gateway.guard.ts    # API anahtarı ve hız sınırı
│   └── ports/              # local · queue · stream · tcp · grpc — mimari farkı burada
├── rag/
│   ├── rag.service.ts      # chunk → embed → store / search
│   ├── chunker.ts          # Metin bölme; tarayıcıda da kullanılır
│   ├── llm/                # Router, circuit breaker, sağlayıcılar ve prompt
│   ├── embeddings/         # Ollama / bulut servisi / fake
│   └── vector-store/       # pgvector · qdrant · memory
├── stream/  worker/  retrieval/
└── common/                 # Metrikler, hatalar, health
proto/retrieval.proto       # gRPC sözleşmesi
web/                        # React paneli ve Edge AI (Transformers.js)
scripts/                    # bench · eval · smoke
infra/                      # Prometheus ve Grafana
docs/                       # Mimari, rapor, örnek belgeler ve değerlendirme seti
```

> Örnek belgeler (`docs/sample/`) ve değerlendirme soruları Farsçadır. Kendi belgelerinizi Türkçe yükleyebilirsiniz; `bge-m3` ve `multilingual-e5-small` Türkçeyi destekler.

## Test

```bash
npm test
```

```bash
npm run typecheck
```
