# Yapay Zekâ Alanında Farklı BT Altyapı Mimarilerinin İncelenmesi
## Vaka çalışması: Bir RAG sistemi için yedi mimarinin uygulanması ve karşılaştırılması

🌍 [فارسی](../report.md) · **Türkçe** · [Deutsch](../de/report.md)

> **Kullanım kılavuzu:** Bu dosya bir rapor taslağıdır. `[[ ... ]]` bölümlerini `npm run bench` ve `npm run eval` çalıştırdıktan sonra kendi sonuçlarınız ve ekran görüntülerinizle doldurun. Metni kendi ifadelerinizle yeniden yazıp tamamlayın.

---

## Özet

Büyük dil modellerinin yaygınlaşmasıyla, bu modelleri kullanıcılara güvenilir, ölçeklenebilir ve düşük maliyetle sunan bir altyapı tasarlamak büyük önem kazanmıştır. Bu projede önce yapay zekâ altyapısının katmanları ile monolitik, olay güdümlü, mikroservis, sunucusuz, uç (edge) ve bulut gibi yaygın dağıtım kalıpları incelenmektedir. Ardından NestJS ile, mantığı yedi mimaride aynı kalan ve yalnızca bileşenlerin çalıştığı yerin değiştiği bir erişimle zenginleştirilmiş üretim (RAG) soru-cevap sistemi uygulanmaktadır: monolitik, iş kuyruklu (BullMQ) ve olay akışlı (Kafka) olay güdümlü, TCP ve gRPC ile mikroservis, uç (tamamen tarayıcıda) ve hibrit (bulut + yerel). Anlamsal önbellek, hız sınırı, circuit breaker ve maliyet hesabı içeren bir AI Gateway katmanı hepsinde ortaktır. Mimariler; yük testi ve Prometheus ile Grafana üzerinden izleme kullanılarak gecikme, ilk token'a kadar geçen süre, verim, indeksleme süresi, kaynak kullanımı ve maliyet açısından, bir değerlendirme setiyle de arama ve yanıt kalitesi açısından karşılaştırılmaktadır. [[En önemli bulguya dair bir cümle]]

**Anahtar kelimeler:** yapay zekâ altyapısı, RAG, mikroservis, olay güdümlü mimari, Edge AI, AI Gateway, vektör veritabanı

---

## Bölüm 1: Giriş

### 1-1. Problem tanımı
Yapay zekâ modelleri, özellikle dil modelleri, geleneksel yazılımlardan farklı bir hesaplama yüküne ve kullanım örüntüsüne sahiptir. Bir isteğin yanıtı birkaç saniye sürebilir, GPU gerektirebilir ve kurum belgeleri gibi dış verilere bağlı olabilir. Altyapı mimarisinin seçimi; gecikmeyi, maliyeti, ölçeklenebilirliği ve sürdürülebilirliği doğrudan etkiler.

### 1-2. Amaçlar
1. Yapay zekâ altyapısının katmanlarını ve yaygın dağıtım mimarilerini incelemek
2. Aynı kod üzerinde yedi farklı mimariyle gerçek bir RAG sistemi uygulamak
3. Mimarileri hız, maliyet ve kalite açısından yük testi, izleme ve değerlendirme setiyle nicel olarak karşılaştırmak
4. Farklı senaryolar için mimari seçim rehberi sunmak

### 1-3. Araştırma soruları
- Eşzamanlı belge indekslemede hangi mimari daha hızlı ve kararlıdır?
- Mikroservis mimarisinde ağ yükü ne kadardır?
- Bir RAG sisteminin asıl darboğazı altyapı mı yoksa dil modeli mi?
- İş kuyruğu (BullMQ) ile olay akışı (Kafka) nasıl farklıdır? Ya TCP ile gRPC?
- Modeli kullanıcı cihazında (Edge) çalıştırmanın sunucuya göre maliyeti ve hızı nedir?
- Anlamsal önbellek ve hibrit mimari gecikmeyi ve maliyeti ne kadar azaltır?
- Chunk boyutu arama ve yanıt kalitesini nasıl etkiler?

---

## Bölüm 2: Kuramsal çerçeve — yapay zekâ altyapısının katmanları

### 2-1. Hesaplama katmanı
CPU, GPU, TPU ve NPU; eğitim (training) ile çıkarım (inference) ihtiyaçlarının farkı. Dağıtık eğitimde veri paralelliği (data parallelism) veriyi birden çok GPU'ya böler, model paralelliği (model parallelism) ise modelin kendisini.

### 2-2. Depolama ve veri katmanı
Data Lake, Object Storage ve vektör veritabanı. İki yaklaşımın karşılaştırılması:
- **Mevcut veritabanına vektör yeteneği eklemek** (ör. PostgreSQL'de pgvector): bakımı yapılacak bir sistem daha az, işlem (transaction) desteği ve diğer verilerle JOIN.
- **Özel vektör veritabanı** (ör. Qdrant, Milvus): büyük ölçekte vektör araması için optimize, quantization ve dağıtım gibi özelliklerle.

HNSW indeksi: yaklaşık en yakın komşu araması için çok katmanlı bir graf; karmaşıklığı yaklaşık logaritmiktir.

### 2-3. Ağ katmanı
Dağıtık eğitimde yüksek bant genişliği ve düşük gecikmenin önemi (InfiniBand) ve servisler arası ağ çağrılarının yanıt gecikmesine etkisi.

### 2-4. Operasyon (MLOps) ve izleme katmanı
Modelin yaşam döngüsü: veri, eğitim, değerlendirme, model kayıt defteri, dağıtım ve izleme. MLflow, Kubeflow, Prometheus ve Grafana gibi araçlar. Temel metrikler: gecikme yüzdelikleri (p50, p95, p99), verim, hata oranı ve kaynak kullanımı.

---

## Bölüm 3: Yapay zekâ sistemleri için dağıtım mimarileri

| Mimari | Fikir | Avantajlar | Dezavantajlar | Uygun olduğu durum |
|---|---|---|---|---|
| Monolitik | Her şey tek süreçte | Basitlik, ağ yükü yok | Bütün olarak ölçeklenir, ağır işler diğerlerini etkiler | Prototip, küçük ekip |
| Olay güdümlü | Ağır iş kuyrukta ve worker'da | Ani yükü emer, yeniden deneme, worker'lar bağımsız ölçeklenir | Karmaşıklık, asenkron sonuç | Belge indeksleme, toplu işleme |
| Mikroservis | Bağımsız servislere bölme | Bağımsız dağıtım ve ölçekleme, sorumluluk ayrımı | Ağ yükü, operasyonel karmaşıklık | Büyük sistemler, birden çok ekip |
| Sunucusuz | Bulutta fonksiyon | Kullanım başına maliyet, sunucu yönetimi yok | Soğuk başlangıç, bellek sınırı | Düşük ve düzensiz yük |
| Uç (Edge) | Cihazda çalıştırma | Düşük gecikme, gizlilik, çevrimdışı | Sınırlı güç, küçük model | Mobil, IoT |
| Bulut / hibrit | Büyük model bulutta | Güçlü modellere erişim | Maliyet, verinin dışarı gönderilmesi | Yüksek yanıt kalitesi |

[[Her satır için bir paragraf yazabilir ve architecture.md'deki diyagramları ekleyebilirsiniz.]]

---

## Bölüm 4: Tasarım ve uygulama

### 4-1. RAG sistemi
Adımlar: belgeyi metne dönüştürme, yaklaşık 800 karakterlik ve 120 karakter örtüşen parçalara bölme, `bge-m3` modeliyle embedding oluşturma, HNSW indeksiyle pgvector veya Qdrant'ta saklama, kosinüs benzerliğiyle erişim ve `qwen2.5:3b` ile kaynak gösteren yanıt üretme.

### 4-2. Tasarım ilkesi: "tek kod, birçok mimari"
RAG mantığı `RagService`'te, yanıtlama yolu `AskPipeline`'da uygulanmıştır ve tüm mimariler bu kodu kullanır. API de hepsi için aynıdır. Fark yalnızca `RetrievalPort` arayüzünün uygulamasındadır:
- `LocalRetrieval`: doğrudan çağrı (Monolitik)
- `QueueRetrieval`: işi BullMQ kuyruğuna koyma (olay güdümlü, iş kuyruğu)
- `StreamRetrieval`: olayı Kafka topic'ine yayımlama (olay güdümlü, olay akışı)
- `TcpRetrieval` ve `GrpcRetrieval`: Retrieval servisini TCP veya gRPC ile çağırma (mikroservis)

Uç mimarisinde aynı chunker, prompt ve benzerlik fonksiyonu sunucu kodundan tarayıcıya import edilir.

Böylece sonuçlardaki farklar kod farkından değil, yalnızca mimariden kaynaklanır. [[architecture.md'deki diyagramları buraya ekleyin.]]

### 4-3. Uç mimarisi (Edge AI)
Tüm RAG, Transformers.js ile tarayıcıdaki bir Web Worker'da çalışır: çok dilli embedding modeli `multilingual-e5-small` (8 bit) ve dil modeli `Qwen2.5-0.5B-Instruct` (4 bit), dizüstü bilgisayarın GPU'sunda WebGPU ile veya CPU'sunda WebAssembly ile. Modeller bir kez (yaklaşık 500 MB) indirilir ve tarayıcıda önbelleğe alınır.

### 4-4. AI Gateway katmanı ve hibrit mimari
- **Anlamsal önbellek:** Yeni sorunun embedding'i önceki bir soruya benziyorsa (kosinüs benzerliği ≥ 0,95), önceki yanıt LLM çağrılmadan döner.
- **LLM yönlendirme:** Birincil ve yedek sağlayıcı, her biri bir circuit breaker ile (Nygard kalıbı). Hibrit mimaride birincil sağlayıcı bir bulut LLM'i, yedek ise yerel modeldir.
- **Streaming:** Yanıt Server-Sent Events ile token token gönderilir ve ilk token'a kadar geçen süre (TTFT) ölçülür.
- **Hız sınırı ve kimlik doğrulama:** İstemci başına token bucket ve API anahtarı.
- **Maliyet:** Token sayımı ve milyon token başına fiyata göre maliyet tahmini.

### 4-5. Teknolojiler
NestJS 12 ve TypeScript, PostgreSQL 17 + pgvector, Qdrant, Redis + BullMQ, Redpanda (Kafka uyumlu), gRPC, Ollama, Transformers.js, React, Prometheus, Grafana, Docker Compose ve yük testi için autocannon. Hepsi ücretsiz ve açık kaynaklıdır.

### 4-6. İzleme
Her sürecin bir `/metrics` endpoint'i vardır. Her RAG adımının süresi (`chunk`, `embed`, `store`, `search`, `cache`, `generate`, `rpc`), ilk token'a kadar geçen süre, token'lar, maliyet, circuit breaker durumu, önbellek hit oranı ve Kafka consumer gecikmesi ölçülür. [[Grafana panelinin ekran görüntüsü]]

### 4-7. Kalite değerlendirme yöntemi
Örnek belgeler üzerinde 24 Farsça ve İngilizce sorudan oluşan bir set; her soru için yanıtı içeren belge ve doğru yanıtın anahtar kelimeleri belirlenmiştir:
- **Arama kalitesi:** Recall@k (doğru belge ilk k sonuçta mı?) ve MRR (ilk doğru sonucun sırasının tersinin ortalaması)
- **Yanıt kalitesi:** Anahtar kelime kapsamı ile kaynaklara sadakat ve ilgililik; bunları yerel bir LLM hakem olarak 1'den 5'e puanlar (LLM-as-a-judge yöntemi, RAGAS'a benzer)

---

## Bölüm 5: Değerlendirme yöntemi ve sonuçlar

### 5-1. Deney ortamı
[[Sistem özellikleri: işlemci, RAM, işletim sistemi, modeller ve sürümler]]

### 5-2. Senaryolar
1. **Eşzamanlı indeksleme:** N belgeyi aynı anda gönderme; API yanıt süresini ve tüm belgelerin aranabilir hâle gelme süresini ölçme
2. **Arama yükü (`/search`):** Yalnızca altyapı, LLM yok
3. **Tam yanıt yükü (`/ask`):** Altyapı + dil modeli
4. **Anlamsal önbellekle yanıt yükü:** Aynı sorular önbellek açıkken; LLM çağrı sayısı ve maliyetle birlikte
5. **Edge:** Tarayıcıda embedding, arama, ilk token ve toplam sürenin ortalaması ile üretim hızı (saniyede token)
6. **Hibrit:** Deney ortasında bulut sağlayıcısını kesme ve yedeğin devreye girme süresini ölçme
7. **Kalite:** Chunk boyutları 300, 800 ve 1500 için `npm run eval`
8. [[İsteğe bağlı deneyler: pgvector ve Qdrant, worker sayısı]]

### 5-3. Sonuçlar
[[results/latest.md ve results/eval-latest.md tablolarını buraya yapıştırın]]

[[results/latest.html grafikleri — ekran görüntüsü]]

---

## Bölüm 6: Analiz

Analizde incelenmesi gereken noktalar. Her birini kendi sayılarınızla doğrulayın veya çürütün:

- **Yükleme sırasında API yanıtı:** Olay güdümlü mimaride ağır iş worker'a taşındığı için API neredeyse anında (`202`) yanıt verir. Ancak "aranabilir hâle gelme süresi" mutlaka daha kısa değildir.
- **Birden çok CPU çekirdeğinin kullanımı:** Node.js tek iş parçacıklıdır. Monolitik yalnızca bir çekirdek kullanır; mikroservis ve worker'lar ise birden çok süreçle birden çok çekirdek kullanabilir. Bunu Grafana'daki CPU panelinde inceleyin.
- **Ağ yükü:** Mikroservisteki `rpc` adımı ağ çağrısının maliyetini gösterir. Bunu toplam yanıt süresiyle karşılaştırın.
- **Asıl darboğaz:** Genellikle `generate` (LLM) süresi `search` süresinin yüzlerce katıdır. Dolayısıyla RAG sistemlerinde arama altyapısını optimize etmek toplam süreye az etki eder; model katmanının ölçeklenmesi (GPU, birden çok model örneği veya daha küçük model) daha önemlidir.
- **Yük altında kararlılık:** Hata oranını ve gecikmenin 99. yüzdeliğini karşılaştırın.
- **İş kuyruğu ve olay akışı:** BullMQ "bir iş, bir worker" için basit ve hızlıdır. Kafka mesajları saklar, yeniden oynatma (replay) ve partition içinde sıra sağlar; ancak broker'ı daha ağırdır ve ölçeği partition sayısıyla sınırlıdır.
- **TCP ve gRPC:** gRPC'nin tipli sözleşmesi ve HTTP/2'si vardır; birden çok ekip ve dil için daha uygundur. Serileştirme yükünü `rpc` adımında ölçün.
- **Anlamsal önbellek:** Tekrarlanan yükte önbellek LLM çağrılarını ve maliyeti neredeyse sıfıra indirir. Riski, eski bir yanıt veya yalnızca görünüşte benzeyen bir soruya yanıt vermektir; benzerlik eşiği bu dengeyi ayarlar.
- **Edge ve sunucu:** Sunucu maliyeti sıfırdır ve veri dışarı çıkmaz; ancak model daha küçük, kalite daha düşüktür ve ilk indirme ile kullanıcının belleği ve pili harcanır.
- **Kalite:** Daha küçük chunk genellikle daha isabetli Recall@1 verir ama LLM'e daha az bağlam ulaşır. `eval` ile ölçün.

---

## Bölüm 7: Sonuç ve öneriler

[[Bulguların özeti ve Bölüm 1'deki araştırma sorularının yanıtları]]

Önerilen seçim rehberi (kendi sonuçlarınızla karşılaştırdıktan sonra düzeltin):
- **Küçük proje veya prototip:** Monolitik
- **Çok sayıda belgenin indekslenmesi veya ani yük:** Olay güdümlü mimari
- **Olayları saklama ve yeniden oynatma ihtiyacı veya birden çok bağımsız tüketici:** Kafka
- **Birden çok ekipli ve her parçanın bağımsız ölçeklenmesi gereken büyük sistem:** Mikroservis (açık sözleşme için gRPC)
- **Tam gizlilik veya çevrimdışı çalışma, daha küçük modeli kabul ederek:** Edge
- **Bulut modelinin kalitesi ile hata toleransı ve maliyet kontrolü:** AI Gateway ve anlamsal önbellekle hibrit

**Gelecek çalışmalar:** Otomatik ölçeklemeyle Kubernetes üzerinde dağıtım, modelin sunucu GPU'sunda çalıştırılması, hibrit arama (BM25 + vektör) ve reranker, OpenTelemetry ile dağıtık izleme.

---

## Kaynaklar

1. P. Lewis et al., "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks," *NeurIPS*, 2020.
2. Y. A. Malkov and D. A. Yashunin, "Efficient and Robust Approximate Nearest Neighbor Search Using Hierarchical Navigable Small World Graphs," *IEEE TPAMI*, 2018.
3. D. Sculley et al., "Hidden Technical Debt in Machine Learning Systems," *NeurIPS*, 2015.
4. J. Dean et al., "Large Scale Distributed Deep Networks," *NeurIPS*, 2012.
5. M. Kleppmann, *Designing Data-Intensive Applications*, O'Reilly, 2017.
6. S. Newman, *Building Microservices*, 2nd ed., O'Reilly, 2021.
7. J. Kreps, N. Narkhede and J. Rao, "Kafka: A Distributed Messaging System for Log Processing," *NetDB Workshop*, 2011.
8. M. T. Nygard, *Release It! Design and Deploy Production-Ready Software*, 2nd ed., Pragmatic Bookshelf, 2018 (circuit breaker kalıbı).
9. L. Wang et al., "Multilingual E5 Text Embeddings: A Technical Report," arXiv:2402.05672, 2024.
10. S. Es et al., "RAGAS: Automated Evaluation of Retrieval Augmented Generation," arXiv:2309.15217, 2023.
11. L. Zheng et al., "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena," *NeurIPS*, 2023.
12. NestJS, BullMQ, Redpanda, gRPC, pgvector, Qdrant, Ollama, Transformers.js ve Prometheus resmî belgeleri.
