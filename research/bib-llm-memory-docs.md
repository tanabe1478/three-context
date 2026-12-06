# LLM エージェントの記憶・時間を考慮した RAG・ドキュメントの陳腐化・コンテキストファイル

調査日 2026-10-26。確認度の意味は README.md を参照。

## LLM エージェントの記憶

### Zhang, Bo, Ma ほか 2024 — LLM エージェントの記憶機構サーベイ
- "A Survey on the Memory Mechanism of Large Language Model based Agents", arXiv:2404.13501
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2404.13501
- 知見: 記憶の定義と必要性を整理し、記憶モジュールの設計と評価を横断的にまとめた初期の総説。後続サーベイから「工学的分類が中心で技術の変遷を説明していない」と批判されている
- 含意: 用語と分類の出発点

### Du, Huang, Zheng ほか 2025 — 記憶の表現と操作
- "Rethinking Memory in LLM based Agents: Representations, Operations, and Emerging Topics", arXiv:2505.00675（v3 2025-12）
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2505.00675
- 知見: 記憶を parametric（重み）と contextual（外部）に分け、操作を consolidation・updating・indexing・forgetting・retrieval・condensation の6つに分解
- 含意: 知見ストアの操作を「記録」だけでなく6操作として設計する

### Hu, Liu, Yue ほか 2025 — Memory in the Age of AI Agents
- arXiv:2512.13564（v2 2026-01）
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2512.13564
- 知見: 形態（token-level / parametric / latent）、機能（factual / experiential / working）、動態（形成・進化・検索）の3軸で分類。agent memory を RAG やコンテキストエンジニアリングと区別し、信頼性を課題とする
- 含意: 確かな事実と経験則を別の種類として持つ

### Pengfei Du 2026 — 自律エージェントの記憶
- "Memory for Autonomous LLM Agents: Mechanisms, Evaluation, and Emerging Frontiers", arXiv:2603.07670
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2603.07670
- 知見: 記憶を write / manage / read のループとして形式化。論点は書き込み時のフィルタリング、矛盾処理、プライバシー統制。未解決課題は継続的な統合と学習による忘却
- 含意: 書き込み時の関門（何を確かな知見と認めるか）を明示的に設計する

### Chhikara, Khant ほか 2025 — Mem0
- "Mem0: Building Production-Ready AI Agents with Scalable Long-Term Memory", arXiv:2504.19413
- 書誌:原典 / 内容:本文（HTML）
- URL: https://arxiv.org/abs/2504.19413
- 知見: 新しい事実ごとに類似記憶を検索し、LLM が ADD / UPDATE / DELETE / NOOP を選ぶ。グラフ版 Mem0g は矛盾した関係を削除せず invalid 印を付けて残す（時間に沿った推論のため）
- 含意: 古い知見は消さず失効させ、履歴を残す

### Zhong, Guo, Gao, Ye, Wang 2024 — MemoryBank
- "MemoryBank: Enhancing Large Language Models with Long-Term Memory", AAAI 2024（arXiv:2305.10250）
- 書誌:二次 / 内容:抄録
- URL: https://arxiv.org/abs/2305.10250
- 知見: エビングハウスの忘却曲線にならい、経過時間と重要度で記憶を強化・忘却する
- 含意: 参照されない知見を見直し候補に回す仕組みの根拠

### Kumar 2026 — The bitter lesson for agent memory
- Arjun Kumar, "The bitter lesson for agent memory", hatchery.build のブログ, 2026-12-02（追加 2026-12-06）
- 書誌:原典 / 内容:二次（Claude が WebFetch で読んだ要約と、読んだ人のメモ。査読のある論文ではない）
- URL: https://hatchery.build/blog/the-bitter-lesson-for-agent-memory
- 知見: エージェント自身のイベントログを FTS5 と SQL で検索させる方式（Tardigrade）が、DolphinBench で 85.7%（Mem0 70.7%、組み込みの記憶 65.7%。Graphon と Supermemory の値は自己申告）。整理した記憶（wiki）を足す効果は、CL-Bench で Sonnet 5.5 が +0.227、Haiku 5.5 が +0.134、Opus 5.5 が −0.011 と、強いモデルほど小さい。BEAM-10M では GPT-6.1 Sol でも 67.0% にとどまる。提案する3階層（L0 キャッシュ・L1 索引・L2 イベントログ）は、実装も評価もしていないと著者が断っている
- 弱点（著者の記述）: 検索のたびに推論の費用と遅延がかかる。効果がモデルの能力に依存する。索引やキャッシュが誤っていると、自信を持って誤答する
- 含意: 抽出と要約を正本にせず、原文への索引とキャッシュとして持つ。何を先に文脈へ入れるかは、人の勘ではなく利用の記録で決める。弱点を補う仕組みは、あり・なしを測れて外せるように作る

## 時間を考慮した知識グラフ・GraphRAG

### Rasmussen ほか 2025 — Zep
- "Zep: A Temporal Knowledge Graph Architecture for Agent Memory", arXiv:2501.13956
- 書誌:原典 / 内容:抄録・二次
- URL: https://arxiv.org/abs/2501.13956
- 知見: episode（生入力）・semantic entity・community の3層グラフ。出来事の発生時刻と取り込み時刻の両方を持つ（bi-temporal）。矛盾した古い事実は削除せず invalid_at を付ける
- 含意: 生ログと抽出した事実を分け、失効日時で管理する

### Edge, Trinh, Cheng ほか 2024 — GraphRAG
- "From Local to Global: A Graph RAG Approach to Query-Focused Summarization", arXiv:2404.16130
- 書誌:二次（複数の検索結果で一致） / 内容:抄録
- URL: https://arxiv.org/abs/2404.16130
- 知見: 文書からエンティティグラフを作り、コミュニティごとに要約を事前生成する。「全体の主要テーマは何か」型の質問で網羅性と多様性が上がる
- 含意: 全体像を問う質問には事前要約が効く。将来の拡張候補

### Peng, Zhu, Liu ほか 2024 — Graph RAG サーベイ
- "Graph Retrieval-Augmented Generation: A Survey", arXiv:2408.08921
- 書誌:二次 / 内容:抄録
- URL: https://arxiv.org/abs/2408.08921
- 知見: Graph-Based Indexing / Graph-Guided Retrieval / Graph-Enhanced Generation の3段階に整理

### Han, Cheung, Wei ほか 2025 — TG-RAG
- "RAG Meets Temporal Graphs: Time-Sensitive Modeling and Retrieval for Evolving Knowledge", arXiv:2510.13590
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2510.13590
- 知見: 既存 RAG は同じ事実の時点の違いを区別できない。タイムスタンプ付き関係グラフと階層的時間グラフを使い、増分更新では新しい時間ノードと祖先だけを再要約する
- 含意: 知見に有効期間を持たせ、増分で更新できるようにする

## ドキュメントの問題と陳腐化

### Aghajani, Nagy, Vega-Márquez, Linares-Vásquez, Moreno, Bavota, Lanza 2019 — ドキュメントの問題
- "Software Documentation Issues Unveiled", ICSE 2019:1199–1210
- 書誌:原典 / 内容:抄録（PDF は 403 で未読）
- URL: https://2019.icse-conferences.org/details/icse-2019-Technical-Papers/49/Software-Documentation-Issues-Unveiled
- 知見: メーリングリスト・Stack Overflow・issue・PR から878件を採掘し、文書の問題のタクソノミーを作った
- 含意: 文書の問題は利用者のやりとりに現れるので、それを品質の信号として拾う
- 備考: カテゴリの内訳と比率は未確認

### Aghajani ほか 2020 — 実務者から見たドキュメント
- "Software Documentation: The Practitioners' Perspective", ICSE 2020:590–601
- 書誌:二次 / 内容:抄録
- URL: https://2020.icse-conferences.org/details/icse-2020-papers/28/Software-Documentation-The-Practitioners-Perspective
- 知見: 実務者146名への2回の調査。作業ごとに有用な文書の種類が違う
- 含意: 作業ごとに必要な文書の種類は違う前提で層を分ける

### Tan, Wagner, Treude 2024 — 古いコード参照の検出
- "Detecting Outdated Code Element References in Software Repository Documentation", EMSE 29(1)（arXiv:2212.01479）
- 書誌:二次 / 内容:抄録
- URL: https://arxiv.org/abs/2212.01479
- 知見: 3,000超の GitHub プロジェクトの多くで、文書が削除済みのコード要素を参照していた。続報（ICSME 2023, arXiv:2307.04291）では人気上位1000件の28.9%に古い参照があり、PR ごとに検査する GitHub Action「DOCER」を提供
- 含意: 知見からコードへの参照を機械的に検査できる形で持つ

### Wen, Nagy, Bavota, Lanza 2019 — コードとコメントの不整合
- "A Large-Scale Empirical Study on Code-Comment Inconsistencies", ICPC 2019
- 書誌:二次 / 内容:未取得（PDF 403）

## コーディングエージェントのコンテキストファイル

### Chatlatanagulchai ほか 2025 — CLAUDE.md の実証研究
- "On the Use of Agentic Coding Manifests: An Empirical Study of Claude Code", PROFES 2025（arXiv:2509.14744）
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2509.14744
- 知見: 253本の CLAUDE.md。構造は浅く、ビルド・実行コマンド、実装の詳細、アーキテクチャ概要が中心
- 含意: 既存の CLAUDE.md には「なぜ」がほぼ書かれていない

### Mohsenimofidi, Galster, Treude, Baltes 2026 — OSS のコンテキストエンジニアリング
- "Context Engineering for AI Agents in Open-Source Software", MSR 2026（arXiv:2510.21413）
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2510.21413
- 知見: 466プロジェクト。定まった構造はまだなく、記述・規範・禁止・説明・条件付きのスタイルが混在
- 含意: 書式は自分たちで決める必要がある

### Gloaguen, Mündler-Sasahara, Müller, Raychev, Vechev 2026 — AGENTS.md の評価
- "Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?", arXiv:2602.11988
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2602.11988
- 知見: コンテキストファイルがあってもタスク成功率は概して上がらず、推論コストは平均20%以上増えた。リポジトリ概要は効かず、標準的でないコーディング慣習の指定には有用
- 含意: 常時読み込むファイルには標準外の慣習と禁止事項だけを置く

### Lulla, Mohsenimofidi, Galster, Zhang, Baltes, Treude 2026 — AGENTS.md と効率
- "On the Impact of AGENTS.md Files on the Efficiency of AI Coding Agents", arXiv:2601.20404
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2601.20404
- 知見: 10リポジトリ124 PR で比較。AGENTS.md ありで実行時間の中央値約28.6%減、出力トークン約16.6%減、完了率は同程度
- 含意: 効果は正答率より探索コストの削減に出る可能性

### Khatri 2026 — コンテキストファイルのアブレーション
- "Do Context Files Help Coding Agents? A Two-Agent Ablation Study on Real Repositories", arXiv:2607.27250
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2607.27250
- 知見: Claude Code と Codex で288回実行。正答率に有意差なし。失敗の原因はリポジトリ知識の欠如ではなく実装力
- 含意: 正答率の効果は小さいと見込み、自分たちの環境で測る

## 確認できなかったもの

- docs-as-code を主題にした査読論文: 見つからない。実務上の概念として扱う
- Lethbridge ほか 2003 "How software engineers use documentation": 未検索
- 時間考慮 RAG 専用のサーベイ: 見つからない。近いものに "It's High Time: A Survey of Temporal Information Retrieval and Question Answering"（arXiv:2505.20243）があるが未読
- Alkadhi ほか SANER 2018（IRC からの根拠抽出）: 題名のみ確認
