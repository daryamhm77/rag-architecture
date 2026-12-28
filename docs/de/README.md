# RAG Infra Lab — Untersuchung von IT-Infrastrukturarchitekturen für KI

🌍 [فارسی](../../README.md) · [Türkçe](../tr/README.md) · **Deutsch**

Ein Frage-Antwort-System über Dokumente (**RAG**, Retrieval-Augmented Generation), geschrieben mit **NestJS und TypeScript**, das **in sieben verschiedenen Architekturen** läuft. Ziel ist es, diese Architekturen **mit echten Messungen** zu vergleichen: Geschwindigkeit, Skalierbarkeit, Kosten und Antwortqualität.

| # | Architektur | Port | Kurzbeschreibung |
|---|---|---|---|
| 1 | **Monolith** | 3001 | Alle Schritte in einem Dienst |
| 2 | **Ereignisgesteuert: Job-Queue (BullMQ)** | 3002 | Indexierung über eine Redis-Queue und separate Worker |
| 3 | **Ereignisgesteuert: Event-Stream (Kafka)** | 3006 | Indexierung über Kafka (Redpanda) und eine Consumer Group |
| 4 | **Microservices: TCP** | 3003 | API-Gateway und Retrieval-Dienst über TCP |
| 5 | **Microservices: gRPC** | 3007 | Dasselbe, mit gRPC und `proto`-Vertrag |
| 6 | **Edge AI** | Browser | Das gesamte RAG im Browser, ohne Server (WebGPU) |
| 7 | **Hybrid (Cloud + lokal)** | beliebig | Suche lokal, Antwort durch ein Cloud-Modell, automatischer Wechsel auf das lokale Modell bei Fehlern |

Gemeinsame Schicht aller Architekturen:

- **AI-Gateway:** API-Schlüssel, Rate Limit, Circuit Breaker, automatischer Modell-Fallback und Token-Kostenrechnung
- **Semantischer Cache:** Ähnliche Fragen werden ohne LLM-Aufruf beantwortet
- **Streaming:** Antwort Token für Token (SSE) und Messung der Zeit bis zum ersten Token (TTFT)
- **Qualitätsbewertung:** Recall@k, MRR und Treue der Antwort zu den Quellen

Alle Werkzeuge sind **kostenlos und Open Source** und laufen auf einem Laptop.

📐 Architekturen und Diagramme: [architecture.md](architecture.md)
📝 Entwurf des Hochschulberichts: [report.md](report.md)

---

## Voraussetzungen

| Werkzeug | Wozu | Installation |
|---|---|---|
| Node.js 22+ | Projekt ausführen | nodejs.org |
| Docker Desktop | Datenbanken, Redis, Kafka und Monitoring | docker.com |
| Ollama | Modelle kostenlos auf dem eigenen Rechner ausführen | ollama.com |

Nach der Installation von Ollama diese beiden Modelle herunterladen (ca. 3 GB):

```bash
ollama pull qwen2.5:3b
```

```bash
ollama pull bge-m3
```

- `qwen2.5:3b` ist das Sprachmodell (LLM) und unterstützt auch Persisch und Deutsch.
- `bge-m3` ist ein mehrsprachiges Embedding-Modell.

> Auf einem schwachen Rechner `qwen2.5:1.5b` herunterladen und in `.env` `LLM_MODEL=qwen2.5:1.5b` setzen.

---

## Ausführen

Zuerst die Konfigurationsdatei anlegen:

```bash
cp .env.example .env
```

### Variante 1: Docker (empfohlen)

Docker Compose arbeitet mit **Profilen**, damit nur läuft, was Sie brauchen:

| Befehl | Was läuft | Speicher (ca.) |
|---|---|---|
| `docker compose up -d --build` | Basis: Monolith, BullMQ-Queue, Microservices (TCP), PostgreSQL und Redis | ~2 GB |
| `docker compose --profile stream up -d` | Zusätzlich Kafka (Redpanda) und sein Worker | +1 GB |
| `docker compose --profile grpc up -d` | Zusätzlich das gRPC-Gateway | +0,4 GB |
| `docker compose --profile monitoring up -d` | Zusätzlich Prometheus und Grafana | +0,5 GB |
| `docker compose --profile qdrant up -d` | Zusätzlich Qdrant (danach `VECTOR_STORE=qdrant`) | +0,5 GB |
| `docker compose --profile full up -d --build` | Alles | ~4 GB |
| `docker compose --profile full down` | Alles stoppen (Daten bleiben erhalten) | — |

| Adresse | Was |
|---|---|
| http://localhost:3001 | Haupt-Dashboard (Architektur oben auf der Seite wählbar) |
| http://localhost:3000 | Grafana → Ordner *RAG Infra Lab* (Profil `monitoring`) |
| http://localhost:9090 | Prometheus (Profil `monitoring`) |

### Variante 2: Ohne Modelle (Testmodus)

Wenn Ollama noch nicht installiert ist oder Sie nur die Infrastruktur messen wollen:

```bash
EMBEDDING_PROVIDER=fake LLM_PROVIDER=fake docker compose up -d --build
```

Ein einfaches wortbasiertes Embedding und ein „Fake-LLM", das aus den Quellen zitiert, ersetzen die Modelle. Um die Generierungszeit zu simulieren, `FAKE_LLM_DELAY_MS=500` und `FAKE_LLM_TOKEN_DELAY_MS=20` hinzufügen.

### Variante 3: Entwicklungsmodus (Node lokal, Infrastruktur in Docker)

```bash
npm install
```

```bash
npm run infra:up
```

```bash
npm run start:core
```

- `start:core` startet die fünf Prozesse der Basisarchitekturen.
- `start:all` startet alle acht Prozesse und benötigt Kafka (`docker compose --profile stream up -d redpanda`).
- Für Grafana in diesem Modus: `npm run infra:host`.

### Hybride Architektur

Die Zeilen aus [`.env.hybrid.example`](../../.env.hybrid.example) in `.env` übernehmen und den Schlüssel eines kostenlosen Cloud-Dienstes wie Groq oder OpenRouter eintragen. Die Suche bleibt lokal, die Antwort erzeugt das Cloud-Modell. Fällt der Cloud-Dienst aus oder liefert Fehler, leitet der Circuit Breaker die Anfragen automatisch an das lokale Modell weiter.

---

## Dashboard

Das Dashboard öffnet sich auf jedem Dienst (z. B. http://localhost:3001) und hat folgende Tabs:

| Tab | Funktion |
|---|---|
| Chat | Antwort Token für Token, Dauer jedes Schritts, Quellen, Kosten und Cache-Status |
| Architektur-Rennen | Dieselbe Frage gleichzeitig an alle laufenden Architekturen, mit Live-Geschwindigkeit |
| Dokumente | Datei hochladen, Beispieldokumente laden und Daten löschen |
| Edge AI | Das gesamte RAG im Browser ausführen und das Ergebnis zum Vergleich speichern |
| AI-Gateway | Provider, Circuit Breaker, Tokens, Kosten, Cache und Rate-Limit-Test |
| Ergebnisse | Diagramme zu Benchmark, Qualitätsbewertung und Edge AI |

**Edge AI:** Beim ersten Mal werden ca. 500 MB Modelle heruntergeladen und im Browser zwischengespeichert. Die Modelle werden nur über die Schaltfläche „Modelle laden" geladen und mit „Speicher freigeben" wieder entfernt.

---

## API

Alle Architekturen haben genau dieselbe API:

| Methode | Pfad | Body | Beschreibung |
|---|---|---|---|
| `POST` | `/documents` | Datei (`multipart`, Feld `file`) oder `{"title","text","chunking"?}` | Dokument indexieren. `201` = indexiert, `202` = in die Queue gestellt |
| `GET` | `/jobs/:id` | — | Status eines Jobs (ereignisgesteuerte Architekturen) |
| `POST` | `/search` | `{"query","topK"?}` | Nur Suche, ohne LLM |
| `POST` | `/ask` | `{"question","topK"?,"cache"?}` | Vollständige Antwort mit Quellen, Schrittdauern, Tokens und Kosten |
| `POST` | `/ask/stream` | wie `/ask` | Dieselbe Antwort, Token für Token (Server-Sent Events) |
| `GET` | `/stats` | — | Anzahl indexierter Chunks |
| `DELETE` | `/documents` | — | Alle Dokumente dieser Architektur löschen |
| `GET` | `/gateway/status` | — | Provider, Circuit Breaker, Kosten, Cache und Rate Limit |
| `DELETE` | `/gateway/cache` | — | Semantischen Cache leeren |
| `GET` | `/health` · `/metrics` | — | Dienststatus und Prometheus-Metriken (ohne Schlüssel) |

Ist `API_KEYS` gesetzt, braucht jede Anfrage den Header `x-api-key` oder `Authorization: Bearer`.

Beispiel:

```bash
curl -X POST localhost:3001/documents -F "file=@docs/sample/02-deployment-architectures.md"
```

```bash
curl -N -X POST localhost:3001/ask/stream -H 'content-type: application/json' -d '{"question":"What are the drawbacks of microservices?"}'
```

---

## Messen und Vergleichen

| Befehl | Aufgabe |
|---|---|
| `npm run smoke` | Prüft, ob alle laufenden Architekturen korrekt funktionieren |
| `npm run bench` | Lasttest auf jeder laufenden Architektur |
| `npm run eval` | Bewertung der Such- und Antwortqualität |

**`bench`** führt für jede Architektur diese Schritte aus: Daten löschen, Dokumente gleichzeitig indexieren, Lasttest auf `/search`, Lasttest auf `/ask` ohne Cache und Lasttest auf `/ask` mit Cache. Ausgaben sind `results/latest.md` (Tabelle), `results/latest.html` (Diagramme) und `results/latest.json`. Nicht laufende Architekturen werden automatisch übersprungen.

```bash
npm run bench -- --duration=30 --connections=20 --ask-connections=2 --copies=5 --targets=monolith,queue
```

**`eval`** misst mit den 24 Fragen in [docs/eval/dataset.json](../eval/dataset.json) für mehrere Chunk-Größen: Recall@1/3/5 und MRR (wurde das richtige Dokument gefunden?), Schlüsselwortabdeckung sowie Treue und Relevanz der Antwort, die ein lokales LLM mit 1–5 bewertet. Die Ausgabe landet in `results/eval-latest.md`.

```bash
npm run eval -- --chunk-sizes=300,800,1500
```

Für einen schnelleren Lauf `--no-judge` (ohne LLM-Bewertung) oder `--no-answers` (nur Suche) hinzufügen.

---

## Vorgeschlagene Experimente für den Bericht

| Experiment | Was ändern | Forschungsfrage |
|---|---|---|
| 1. Architekturvergleich | `docker compose --profile full up -d`, dann `npm run bench` | Welche Architektur ist bei Indexierung, Suche und Antwort besser? |
| 2. BullMQ vs. Kafka | Zeilen für Queue und Event-Stream vergleichen | Wie unterscheiden sich Job-Queue und Event-Stream in Latenz und Durchsatz? |
| 3. TCP vs. gRPC | Microservice-Zeilen vergleichen | Was kosten typisierter Vertrag und HTTP/2? |
| 4. pgvector vs. Qdrant | `VECTOR_STORE=qdrant` und Profil `qdrant` | Wie viel schneller ist eine dedizierte Vektordatenbank? |
| 5. Worker-Skalierung | `WORKER_REPLICAS=1`, dann `3`, mit `--copies=10` | Wie stark verkürzen mehr Worker die Indexierung? |
| 6. Wirkung des semantischen Caches | `/ask`-Zeilen mit und ohne Cache | Wie stark senkt der Cache Latenz und Kosten? |
| 7. Edge vs. Server | Tab Edge AI → „Messen", dann `npm run bench` | Was kostet die Ausführung auf dem Gerät des Nutzers, wie schnell ist sie? |
| 8. Hybrid und Fehlertoleranz | `.env.hybrid.example`, Internet während des Laufs trennen | Wie schnell greift der Fallback, was kostet es? |
| 9. Qualität vs. Chunk-Größe | `npm run eval -- --chunk-sizes=300,800,1500` | Wie beeinflusst die Chunk-Größe Recall und Treue? |

---

## Energieverbrauch auf dem Laptop

- Nur die benötigten Profile starten. Nach der Arbeit `docker compose --profile full down` ausführen.
- Jeder Container hat ein Speicher- und CPU-Limit. Prometheus sammelt alle 15 Sekunden Daten.
- Ist der Browser-Tab verborgen, sendet das Dashboard keine Anfragen.
- `bench` ist standardmäßig kurz (10 Sekunden pro Phase).
- Edge-AI-Modelle werden nur per Schaltfläche geladen. Danach „Speicher freigeben" drücken.
- Für Tests ohne Modelle erzeugt der `fake`-Modus nahezu keine Rechenlast.

---

## Projektstruktur

```
src/
├── main.ts                 # API — mit --arch=monolith|queue|stream|microservice|grpc
├── worker.main.ts          # BullMQ-Queue-Worker
├── stream-worker.main.ts   # Kafka-Consumer-Group
├── retrieval.main.ts       # Retrieval-Dienst (TCP und gRPC)
├── config.ts               # Alle Einstellungen aus env
├── api/
│   ├── rag.controller.ts   # Gemeinsame API aller Architekturen, inkl. SSE
│   ├── ask-pipeline.ts     # embed → Cache → Suche → LLM
│   ├── semantic-cache.ts   # Semantischer Cache
│   ├── gateway.guard.ts    # API-Schlüssel und Rate Limit
│   └── ports/              # local · queue · stream · tcp · grpc — hier liegt der Architekturunterschied
├── rag/
│   ├── rag.service.ts      # chunk → embed → store / search
│   ├── chunker.ts          # Textaufteilung; wird auch im Browser genutzt
│   ├── llm/                # Router, Circuit Breaker, Provider und Prompt
│   ├── embeddings/         # Ollama / Cloud-Dienst / fake
│   └── vector-store/       # pgvector · qdrant · memory
├── stream/  worker/  retrieval/
└── common/                 # Metriken, Fehler, Health
proto/retrieval.proto       # gRPC-Vertrag
web/                        # React-Dashboard und Edge AI (Transformers.js)
scripts/                    # bench · eval · smoke
infra/                      # Prometheus und Grafana
docs/                       # Architektur, Bericht, Beispieldokumente und Bewertungsset
```

> Die Beispieldokumente (`docs/sample/`) und Bewertungsfragen sind auf Persisch. Eigene Dokumente können auf Deutsch hochgeladen werden; `bge-m3` und `multilingual-e5-small` unterstützen Deutsch.

## Tests

```bash
npm test
```

```bash
npm run typecheck
```
