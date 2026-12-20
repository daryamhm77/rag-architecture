# Untersuchung verschiedener IT-Infrastrukturarchitekturen im Bereich der Künstlichen Intelligenz
## Fallstudie: Implementierung und Vergleich von sieben Architekturen für ein RAG-System

🌍 [فارسی](../report.md) · [Türkçe](../tr/report.md) · **Deutsch**

> **Hinweis zur Verwendung:** Diese Datei ist ein Berichtsentwurf. Die Abschnitte `[[ ... ]]` nach dem Ausführen von `npm run bench` und `npm run eval` mit Ihren eigenen Ergebnissen und Screenshots füllen. Den Text in eigenen Worten umformulieren und ergänzen.

---

## Zusammenfassung

Mit der Verbreitung großer Sprachmodelle ist es sehr wichtig geworden, eine Infrastruktur zu entwerfen, die diese Modelle zuverlässig, skalierbar und kostengünstig bereitstellt. In diesem Projekt werden zunächst die Schichten der KI-Infrastruktur und gängige Bereitstellungsmuster betrachtet: monolithisch, ereignisgesteuert, Microservices, serverlos, Edge und Cloud. Anschließend wird mit NestJS ein Frage-Antwort-System auf Basis von Retrieval-Augmented Generation (RAG) implementiert, dessen Logik in sieben Architekturen identisch bleibt und bei dem sich nur der Ausführungsort der Komponenten ändert: monolithisch, ereignisgesteuert mit Job-Queue (BullMQ) und mit Event-Stream (Kafka), Microservices mit TCP und mit gRPC, Edge (vollständig im Browser) und hybrid (Cloud + lokal). Eine AI-Gateway-Schicht mit semantischem Cache, Rate Limit, Circuit Breaker und Kostenrechnung ist allen gemeinsam. Die Architekturen werden mit Lasttests und Monitoring über Prometheus und Grafana hinsichtlich Latenz, Zeit bis zum ersten Token, Durchsatz, Indexierungszeit, Ressourcenverbrauch und Kosten verglichen, sowie mit einem Bewertungsset hinsichtlich der Such- und Antwortqualität. [[Ein Satz zum wichtigsten Ergebnis]]

**Schlüsselwörter:** KI-Infrastruktur, RAG, Microservices, ereignisgesteuerte Architektur, Edge AI, AI-Gateway, Vektordatenbank

---

## Kapitel 1: Einleitung

### 1-1. Problemstellung
KI-Modelle, insbesondere Sprachmodelle, haben eine andere Rechenlast und ein anderes Nutzungsmuster als klassische Software. Die Antwort auf eine Anfrage kann mehrere Sekunden dauern, eine GPU erfordern und von externen Daten wie Unternehmensdokumenten abhängen. Die Wahl der Infrastrukturarchitektur wirkt sich direkt auf Latenz, Kosten, Skalierbarkeit und Wartbarkeit aus.

### 1-2. Ziele
1. Überblick über die Schichten der KI-Infrastruktur und gängige Bereitstellungsarchitekturen
2. Implementierung eines echten RAG-Systems in sieben Architekturen auf derselben Codebasis
3. Quantitativer Vergleich der Architekturen hinsichtlich Geschwindigkeit, Kosten und Qualität mit Lasttests, Monitoring und Bewertungsset
4. Ein Leitfaden zur Architekturwahl für verschiedene Szenarien

### 1-3. Forschungsfragen
- Welche Architektur ist bei gleichzeitiger Indexierung von Dokumenten schneller und stabiler?
- Wie hoch ist der Netzwerk-Overhead in der Microservice-Architektur?
- Ist der eigentliche Engpass eines RAG-Systems die Infrastruktur oder das Sprachmodell?
- Wie unterscheiden sich Job-Queue (BullMQ) und Event-Stream (Kafka)? Und TCP und gRPC?
- Was kostet die Ausführung des Modells auf dem Gerät des Nutzers (Edge) im Vergleich zum Server, und wie schnell ist sie?
- Wie stark senken semantischer Cache und hybride Architektur Latenz und Kosten?
- Wie beeinflusst die Chunk-Größe die Such- und Antwortqualität?

---

## Kapitel 2: Theoretische Grundlagen — Schichten der KI-Infrastruktur

### 2-1. Rechenschicht
CPU, GPU, TPU und NPU; Unterschied zwischen Training und Inferenz. Im verteilten Training teilt Datenparallelität (data parallelism) die Daten auf mehrere GPUs auf, Modellparallelität (model parallelism) das Modell selbst.

### 2-2. Speicher- und Datenschicht
Data Lake, Object Storage und Vektordatenbank. Vergleich zweier Ansätze:
- **Vektorfähigkeit in einer bestehenden Datenbank** (z. B. pgvector in PostgreSQL): ein System weniger zu betreiben, Transaktionen und JOINs mit anderen Daten.
- **Dedizierte Vektordatenbank** (z. B. Qdrant, Milvus): optimiert für Vektorsuche in großem Maßstab, mit Funktionen wie Quantisierung und Verteilung.

HNSW-Index: ein mehrschichtiger Graph für die approximative Nächste-Nachbarn-Suche mit annähernd logarithmischer Komplexität.

### 2-3. Netzwerkschicht
Bedeutung hoher Bandbreite und niedriger Latenz im verteilten Training (InfiniBand) sowie die Wirkung von Netzwerkaufrufen zwischen Diensten auf die Antwortlatenz.

### 2-4. Betriebsschicht (MLOps) und Monitoring
Lebenszyklus eines Modells: Daten, Training, Bewertung, Model Registry, Bereitstellung und Monitoring. Werkzeuge wie MLflow, Kubeflow, Prometheus und Grafana. Zentrale Metriken: Latenzperzentile (p50, p95, p99), Durchsatz, Fehlerrate und Ressourcenverbrauch.

---

## Kapitel 3: Bereitstellungsarchitekturen für KI-Systeme

| Architektur | Idee | Vorteile | Nachteile | Geeignet für |
|---|---|---|---|---|
| Monolithisch | Alles in einem Prozess | Einfachheit, kein Netzwerk-Overhead | Skaliert nur als Ganzes, schwere Aufgaben bremsen alles | Prototyp, kleines Team |
| Ereignisgesteuert | Schwere Arbeit in Queue und Worker | Fängt Lastspitzen ab, Wiederholung, Worker unabhängig skalierbar | Komplexität, asynchrones Ergebnis | Dokumentindexierung, Stapelverarbeitung |
| Microservices | Aufteilung in unabhängige Dienste | Unabhängige Bereitstellung und Skalierung, klare Zuständigkeiten | Netzwerk-Overhead, operative Komplexität | Große Systeme, mehrere Teams |
| Serverlos | Funktion in der Cloud | Kosten nach Nutzung, keine Serververwaltung | Kaltstart, Speichergrenzen | Geringe, unregelmäßige Last |
| Edge | Ausführung auf dem Gerät | Niedrige Latenz, Datenschutz, offline | Begrenzte Leistung, kleines Modell | Mobilgeräte, IoT |
| Cloud / hybrid | Großes Modell in der Cloud | Zugang zu starken Modellen | Kosten, Daten verlassen die Organisation | Hohe Antwortqualität |

[[Zu jeder Zeile können Sie einen Absatz schreiben und die Diagramme aus architecture.md ergänzen.]]

---

## Kapitel 4: Entwurf und Implementierung

### 4-1. Das RAG-System
Schritte: Umwandlung des Dokuments in Text, Aufteilung in Abschnitte von etwa 800 Zeichen mit 120 Zeichen Überlappung, Embeddings mit dem Modell `bge-m3`, Speicherung in pgvector oder Qdrant mit HNSW-Index, Suche nach Kosinus-Ähnlichkeit und Antworterzeugung mit `qwen2.5:3b` samt Quellenangaben.

### 4-2. Entwurfsprinzip: „ein Code, viele Architekturen"
Die RAG-Logik ist in `RagService` und der Antwortpfad in `AskPipeline` implementiert; alle Architekturen nutzen diesen Code. Auch die API ist für alle gleich. Der Unterschied liegt nur in der Implementierung der Schnittstelle `RetrievalPort`:
- `LocalRetrieval`: direkter Aufruf (Monolith)
- `QueueRetrieval`: Job in die BullMQ-Queue stellen (ereignisgesteuert, Job-Queue)
- `StreamRetrieval`: Ereignis in einem Kafka-Topic veröffentlichen (ereignisgesteuert, Event-Stream)
- `TcpRetrieval` und `GrpcRetrieval`: Aufruf des Retrieval-Dienstes über TCP oder gRPC (Microservices)

In der Edge-Architektur werden derselbe Chunker, Prompt und dieselbe Ähnlichkeitsfunktion aus dem Servercode im Browser importiert.

So stammen Unterschiede in den Ergebnissen nur aus der Architektur und nicht aus unterschiedlichem Code. [[Diagramme aus architecture.md hier einfügen.]]

### 4-3. Edge-Architektur (Edge AI)
Das gesamte RAG läuft in einem Web Worker des Browsers mit Transformers.js: das mehrsprachige Embedding-Modell `multilingual-e5-small` (8 Bit) und das Sprachmodell `Qwen2.5-0.5B-Instruct` (4 Bit), auf der GPU des Laptops über WebGPU oder auf der CPU über WebAssembly. Die Modelle werden einmal heruntergeladen (ca. 500 MB) und im Browser zwischengespeichert.

### 4-4. AI-Gateway-Schicht und hybride Architektur
- **Semantischer Cache:** Ähnelt das Embedding einer neuen Frage einer früheren (Kosinus-Ähnlichkeit ≥ 0,95), wird die frühere Antwort ohne LLM-Aufruf zurückgegeben.
- **LLM-Routing:** primärer Provider und Fallback, jeweils mit einem Circuit Breaker (Muster nach Nygard). In der hybriden Architektur ist der primäre Provider ein Cloud-LLM und der Fallback das lokale Modell.
- **Streaming:** Die Antwort wird per Server-Sent Events Token für Token gesendet, und die Zeit bis zum ersten Token (TTFT) wird gemessen.
- **Rate Limit und Authentifizierung:** Token Bucket pro Client und API-Schlüssel.
- **Kosten:** Zählung der Tokens und Kostenschätzung nach Preis pro Million Tokens.

### 4-5. Technologien
NestJS 12 und TypeScript, PostgreSQL 17 + pgvector, Qdrant, Redis + BullMQ, Redpanda (Kafka-kompatibel), gRPC, Ollama, Transformers.js, React, Prometheus, Grafana, Docker Compose und autocannon für Lasttests. Alle kostenlos und Open Source.

### 4-6. Monitoring
Jeder Prozess hat einen Endpoint `/metrics`. Gemessen werden die Dauer jedes RAG-Schritts (`chunk`, `embed`, `store`, `search`, `cache`, `generate`, `rpc`), die Zeit bis zum ersten Token, Tokens, Kosten, der Zustand des Circuit Breakers, die Cache-Trefferquote und der Consumer-Lag in Kafka. [[Screenshot des Grafana-Dashboards]]

### 4-7. Methode der Qualitätsbewertung
Ein Set aus 24 persischen und englischen Fragen zu den Beispieldokumenten; für jede Frage sind das Dokument mit der Antwort und die Schlüsselwörter einer korrekten Antwort festgelegt:
- **Suchqualität:** Recall@k (ist das richtige Dokument unter den ersten k Treffern?) und MRR (Mittelwert des Kehrwerts des Rangs des ersten richtigen Treffers)
- **Antwortqualität:** Schlüsselwortabdeckung sowie Treue zu den Quellen und Relevanz, die ein lokales LLM als Bewerter mit 1 bis 5 benotet (Methode LLM-as-a-judge, ähnlich RAGAS)

---

## Kapitel 5: Bewertungsmethode und Ergebnisse

### 5-1. Versuchsumgebung
[[Systemdaten: Prozessor, RAM, Betriebssystem, Modelle und Versionen]]

### 5-2. Szenarien
1. **Gleichzeitige Indexierung:** N Dokumente gleichzeitig senden; Antwortzeit der API und Zeit, bis alle Dokumente durchsuchbar sind, messen
2. **Suchlast (`/search`):** nur Infrastruktur, ohne LLM
3. **Last mit vollständiger Antwort (`/ask`):** Infrastruktur + Sprachmodell
4. **Antwortlast mit semantischem Cache:** dieselben Fragen mit aktivem Cache, samt Anzahl der LLM-Aufrufe und Kosten
5. **Edge:** mittlere Dauer von Embedding, Suche, erstem Token und Gesamtzeit sowie Generierungsgeschwindigkeit (Tokens pro Sekunde) im Browser
6. **Hybrid:** Trennen des Cloud-Providers mitten im Versuch und Messen der Zeit, bis der Fallback greift
7. **Qualität:** `npm run eval` für die Chunk-Größen 300, 800 und 1500
8. [[Optionale Experimente: pgvector vs. Qdrant, Anzahl der Worker]]

### 5-3. Ergebnisse
[[Tabellen aus results/latest.md und results/eval-latest.md hier einfügen]]

[[Diagramme aus results/latest.html — Screenshot]]

---

## Kapitel 6: Analyse

Punkte, die bei der Analyse zu prüfen sind. Bestätigen oder widerlegen Sie jeden mit Ihren eigenen Zahlen:

- **API-Antwort beim Upload:** In der ereignisgesteuerten Architektur antwortet die API fast sofort (`202`), da die schwere Arbeit an den Worker übergeht. Die „Zeit bis zur Durchsuchbarkeit" ist aber nicht unbedingt kürzer.
- **Nutzung mehrerer CPU-Kerne:** Node.js ist single-threaded. Der Monolith nutzt nur einen Kern; Microservices und Worker bestehen aus mehreren Prozessen und können mehrere Kerne nutzen. Prüfen Sie dies im CPU-Diagramm in Grafana.
- **Netzwerk-Overhead:** Der Schritt `rpc` in den Microservices zeigt die Kosten des Netzwerkaufrufs. Vergleichen Sie ihn mit der gesamten Antwortzeit.
- **Eigentlicher Engpass:** Meist ist die Dauer von `generate` (LLM) hunderte Male größer als die von `search`. Die Optimierung der Suchinfrastruktur wirkt sich in RAG-Systemen daher kaum auf die Gesamtzeit aus; wichtiger ist die Skalierung der Modellschicht (GPU, mehrere Modellinstanzen oder ein kleineres Modell).
- **Stabilität unter Last:** Fehlerrate und 99. Perzentil der Latenz vergleichen.
- **Job-Queue vs. Event-Stream:** BullMQ ist für „ein Job, ein Worker" einfach und schnell. Kafka bewahrt Nachrichten auf und ermöglicht Wiederabspielen (Replay) und Reihenfolge innerhalb einer Partition, hat aber einen schwereren Broker, und die Skalierung ist durch die Partitionsanzahl begrenzt.
- **TCP vs. gRPC:** gRPC hat einen typisierten Vertrag und HTTP/2 und eignet sich besser für mehrere Teams und Sprachen. Den Serialisierungs-Overhead im Schritt `rpc` messen.
- **Semantischer Cache:** Bei wiederholter Last senkt der Cache LLM-Aufrufe und Kosten nahezu auf null. Das Risiko sind veraltete Antworten oder Antworten auf nur scheinbar ähnliche Fragen; der Ähnlichkeitsschwellwert steuert diesen Kompromiss.
- **Edge vs. Server:** Keine Serverkosten, und die Daten verlassen das Gerät nicht; dafür ist das Modell kleiner, die Qualität geringer, und erster Download, Speicher und Akku des Nutzers werden beansprucht.
- **Qualität:** Kleinere Chunks liefern meist ein genaueres Recall@1, geben dem LLM aber weniger Kontext. Mit `eval` messen.

---

## Kapitel 7: Fazit und Empfehlungen

[[Zusammenfassung der Ergebnisse und Antworten auf die Forschungsfragen aus Kapitel 1]]

Vorgeschlagener Auswahlleitfaden (nach Abgleich mit Ihren eigenen Ergebnissen anpassen):
- **Kleines Projekt oder Prototyp:** Monolith
- **Indexierung großer Dokumentmengen oder Lastspitzen:** ereignisgesteuerte Architektur
- **Ereignisse aufbewahren und erneut abspielen, oder mehrere unabhängige Konsumenten:** Kafka
- **Großes System mit mehreren Teams und unabhängiger Skalierung jedes Teils:** Microservices (gRPC für einen expliziten Vertrag)
- **Vollständiger Datenschutz oder Offline-Betrieb, unter Inkaufnahme eines kleineren Modells:** Edge
- **Qualität eines Cloud-Modells mit Fehlertoleranz und Kostenkontrolle:** hybrid mit AI-Gateway und semantischem Cache

**Ausblick:** Bereitstellung auf Kubernetes mit automatischer Skalierung, Ausführung des Modells auf einer Server-GPU, hybride Suche (BM25 + Vektor) und Reranker sowie verteiltes Tracing mit OpenTelemetry.

---

## Literatur

1. P. Lewis et al., "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks," *NeurIPS*, 2020.
2. Y. A. Malkov and D. A. Yashunin, "Efficient and Robust Approximate Nearest Neighbor Search Using Hierarchical Navigable Small World Graphs," *IEEE TPAMI*, 2018.
3. D. Sculley et al., "Hidden Technical Debt in Machine Learning Systems," *NeurIPS*, 2015.
4. J. Dean et al., "Large Scale Distributed Deep Networks," *NeurIPS*, 2012.
5. M. Kleppmann, *Designing Data-Intensive Applications*, O'Reilly, 2017.
6. S. Newman, *Building Microservices*, 2nd ed., O'Reilly, 2021.
7. J. Kreps, N. Narkhede and J. Rao, "Kafka: A Distributed Messaging System for Log Processing," *NetDB Workshop*, 2011.
8. M. T. Nygard, *Release It! Design and Deploy Production-Ready Software*, 2nd ed., Pragmatic Bookshelf, 2018 (Circuit-Breaker-Muster).
9. L. Wang et al., "Multilingual E5 Text Embeddings: A Technical Report," arXiv:2402.05672, 2024.
10. S. Es et al., "RAGAS: Automated Evaluation of Retrieval Augmented Generation," arXiv:2309.15217, 2023.
11. L. Zheng et al., "Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena," *NeurIPS*, 2023.
12. Offizielle Dokumentation von NestJS, BullMQ, Redpanda, gRPC, pgvector, Qdrant, Ollama, Transformers.js und Prometheus.
