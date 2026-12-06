# 設計根拠・アーキテクチャ知識管理・ADR

調査日 2026-10-26。確認度の意味は README.md を参照。

## design rationale（設計根拠）

### Kunz & Rittel 1970 / Conklin & Begeman 1988 — IBIS と gIBIS
- Conklin, J. & Begeman, M. L. (1988) "gIBIS: a hypertext tool for exploratory policy discussion", ACM TOIS 6(4):303–331。CSCW '88 版もあり。前身は Hypertext '87 の "gIBIS: A Hypertext Tool for Team Design Deliberation"
- 書誌:二次 / 内容:二次
- URL: https://homepages.cwi.nl/~media/bridge/entries/conklin:ht87.html 、解説 https://eight2late.com/category/issue-based-information-system/page/6
- 知見: IBIS（論点・案・賛否で議論を構造化する記法）をハイパーテキストで実装し、チームの議論をその場で記録する。後に商用ツール Questmap につながった
- 含意: 議論の構造化記法の古典。ただし書く時点での構造化は負担になる（Buckingham Shum 1994）

### Regli, Hu, Atwood, Sun 2000 — 設計根拠システムのサーベイ
- "A Survey of Design Rationale Systems: Approaches, Representation, Capture and Retrieval", Engineering with Computers 16:209–235
- 書誌:原典 / 内容:抄録
- URL: https://researchdiscovery.drexel.edu/esploro/outputs/journalArticle/A-survey-of-design-rationale-systems/991019167672004721
- 知見: 議論型（IBIS など）、記述型、プロセス型（REMAP、DRIVE、PHIDIAS など）に分類。獲得と検索を未解決課題としている
- 含意: 表現形式より先に、獲得と検索の経路を設計する

### Burge, Carroll, McCall, Mistrik 2008 — Rationale-Based Software Engineering
- Springer, ISBN 978-3-540-77582-9
- 書誌:原典 / 内容:二次
- URL: https://link.springer.com/10.1007/978-3-540-77583-6
- 知見: rationale を要求定義から保守・再設計まで一貫して扱った包括書とされる
- 含意: 用語を統一する際の参照元

### Dutoit, McCall, Mistrík, Paech 編 2006 — Rationale Management in Software Engineering
- Springer, DOI 10.1007/978-3-540-30998-7
- 書誌:原典 / 内容:二次
- 知見: 冒頭章が IBIS / QOC 系の歴史サーベイ。要求工学とアーキテクチャでの rationale 管理を扱う

### Buckingham Shum & Hammond 1994 — 議論型設計根拠のコスト
- "Argumentation-Based Design Rationale: What Use at What Cost?", Int. J. Human-Computer Studies 40(4):603–652
- 書誌:二次（引用元から確認） / 内容:二次
- 知見: 議論型の記法は推論を補強する一方、妨げる証拠もある。半形式記法は利用者の負担を増やす
- 含意: 書く時点で構造化を強制しない

### Lee 1997 — Design rationale systems: understanding the issues
- IEEE Expert 12(3):78–85, DOI 10.1109/64.592267
- 書誌:原典 / 内容:未取得

### Tang, Babar, Gorton, Han 2006 — アーキテクチャ設計根拠の調査
- "A survey of architecture design rationale", JSS 79(12):1792–1804
- 書誌:原典 / 内容:抄録
- URL: https://figshare.swinburne.edu.au/articles/report/A_survey_of_architecture_design_rationale/26269849
- 知見: 実務者81名の回答。rationale の価値は認識されているが、記録には障壁がある。手法とツールの支援が不足
- 含意: 価値の認識だけでは記録は定着しない

## AKM（アーキテクチャ知識管理）

### Jansen & Bosch 2005 — knowledge vaporization
- "Software Architecture as a Set of Architectural Design Decisions", WICSA 2005
- 書誌:二次 / 内容:二次
- URL（言及論文）: https://arxiv.org/pdf/1704.04798
- 知見: 決定を記録しないと根拠が失われる現象を knowledge vaporization（知識の蒸発）と呼んだ。保守コスト増、アーキテクチャのドリフトと侵食につながる
- 備考: Bosch 2004 を初出とする記述もあるが、原典は確認していない

### Capilla, Jansen, Tang, Avgeriou, Babar 2016 — AKM の10年
- "10 years of software architecture knowledge management: Practice and future", JSS 116:191–205, DOI 10.1016/j.jss.2015.08.054
- 書誌:原典 / 内容:未取得（ScienceDirect が 403）
- 備考: 改善時に本文を読む価値が高い

### Weinreich & Groher 2016 — AKM 手法の系統的文献レビュー
- "Software architecture knowledge management approaches and their support for knowledge management activities: A systematic literature review", IST 80:265–286, DOI 10.1016/j.infsof.2016.09.007
- 書誌:原典 / 内容:抄録
- URL: https://se.jku.at/software-architecture-knowledge-management-approaches-and-their-support-for-knowledge-management-activities-a-systematic-literature-review/
- 知見: 115研究から56手法。大半は記録済み知識の「利用」に集中し、「獲得」と「保守」の支援が薄い。これが実務普及の制約
- 含意: 保守（更新・失効）を最初から機能に含める

### Weinreich, Groher, Miesbauer 2015 — 設計決定の実務調査
- "An expert survey on kinds, influence factors and documentation of design decisions in practice", FGCS 47:145–160, DOI 10.1016/j.future.2014.12.002
- 書誌:原典 / 内容:抄録
- 知見: 22社25名の熟練者。決定の種類、影響要因、記録方法、決定を復元する情報源を整理
- 含意: 決定は既存の成果物の中に暗黙に残っており、そこから復元できる

### Dasanayake, Markkula, Aaramaa, Oivo 2015 — 決定の実践と課題
- "Software Architecture Decision-Making Practices and Challenges: An Industrial Case Study", ASWEC 2015
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/1610.09240
- 知見: 3社の事例。体系的な手法はほぼ採用されていない。時間に追われる現場は重いプロセスを拒み、軽量な手段を求める

## ADR

### Buchgeher, Schöberl, Geist, Dorninger, Haindl, Weinreich 2023 — GitHub 上の ADR
- "Using Architecture Decision Records in Open Source Projects – An MSR Study on GitHub", IEEE Access 11:63725–63740, DOI 10.1109/ACCESS.2023.3287654
- 書誌:原典 / 内容:抄録
- 知見: ADR を持つリポジトリは921件。毎年増えているが普及率は低い。約半数は1〜5件で止まっている。定着したリポジトリでは2人以上が長期に書いている。Nygard 形式が最多
- 含意: 個人ではなくチームの習慣として回す

### de Santana Junior ほか 2026 — ADR の採用と影響
- "Architecture Decision Records: Adoption, Impact, and Developer Engagement in Open-Source Software", ICSA 2026
- 書誌:原典 / 内容:抄録
- URL: https://conf.researchr.org/details/icsa-2026/icsa-2026-papers/34/Architecture-Decision-Records-Adoption-Impact-and-Developer-Engagement-in-Open-Sou
- 知見: 921リポジトリを再分析。約5,800件の ADR のうち約63%が最初から accepted で作られ、検討過程が残っていない。ADR の量と品質指標の相関は小さい
- 含意: 状態遷移と却下した案を残せる形式にする

### Nogueira, Silva, Conte 2026 — ADR テンプレートの比較
- "One Size Fits All? An Empirical Comparison of ADR Templates regarding Comprehension, Usability, and Ease of Adoption", arXiv:2604.27333
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2604.27333
- 知見: 5テンプレートを比較し、上位2つで学生実験。Nygard は簡潔で総合点が高く、MADR は構造が細かい
- 含意: 既定は軽量テンプレートにし、必要なときだけ詳細形式を使う
- 備考: 被験者が学生である点は実務への外挿で注意

### Gupta, Dhar, Feitosa, Vaidhyanathan 2026 — LLM による ADR 生成の文脈戦略
- "Context Matters: Evaluating Context Strategies for Automated ADR Generation Using LLMs", EASE 2026
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2604.03826
- 知見: 直近3〜5件の ADR を文脈に入れると品質と効率のバランスがよい。検索で文脈を選ぶ方式（RAG）が効くのは時系列に沿わない横断的な決定の場合
- 含意: ADR 下書きスキルの文脈の選び方

### Zdun, Capilla, Tran, Zimmermann 2013 — 持続可能な設計決定
- "Sustainable Architectural Design Decisions", IEEE Software 30(6):46–53, DOI 10.1109/MS.2013.97
- 書誌:原典 / 内容:二次
- 知見: 進化しても有効であり続ける決定の評価基準と産業事例の教訓。Y-statements（決定を1文で書く形式）の出典
- 含意: INDEX.md の1行要約に Y-statement を使える

## フロー情報からの決定・根拠の抽出

### Alkadhi, Laţa, Guzman, Bruegge 2017 — 開発チャットの rationale
- "Rationale in Development Chat Messages: An Exploratory Study", MSR 2017
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/1704.08500
- 知見: 3プロジェクト約8,700件のチャット。チャットは rationale を豊富に含み、機械学習で検出できる見込みがある
- 関連: REACT（ESEM 2017、チャットの rationale に軽量に注釈を付ける手法） https://ase.in.tum.de/lehrstuhl_1/research/paper/alkadhi2017react.pdf （書誌:原典 / 内容:抄録）
- 含意: Slack を一次情報源として扱える

### Bhat, Shumaiev, Biesdorf, Hohenstein, Matthes 2017 — issue からの設計決定抽出
- "Automatic Extraction of Design Decisions from Issue Management Systems: A Machine Learning Based Approach", ECSA 2017
- 書誌:二次 / 内容:抄録
- URL: https://www.cs.cit.tum.de/sebis/publications/2017/bh17a
- 知見: 1,500件超の issue。線形 SVM で決定検出 91.29%、構造的・振る舞い的・禁止の3種分類 82.79%
- 含意: 検出・分類は古典的な機械学習でも実用水準に届くが、1割前後は誤る

### Fu, Liang, Li, Yang 2021 — 決定の多クラス分類
- "A Machine Learning Based Ensemble Method for Automatic Multiclass Classification of Decisions", EASE 2021
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2105.01011
- 知見: Hibernate 開発者メーリングリストの決定を5種類に分類。最良構成で重み付き F1 0.727
- 含意: 自動分類は7割程度。人の確認を前提にする
- 関連: Li, Liang, Liu APSEC 2019（Hibernate メーリングリストの決定の探索的研究）は書誌:二次 / 内容:未取得

### Sharma, Savarimuthu, Stanger 2021 — メールアーカイブからの決定根拠抽出
- "Extracting Rationale for Open Source Software Development Decisions — A Study of Python Email Archives", ICSE 2021
- 書誌:原典 / 内容:抄録
- URL: https://arxiv.org/abs/2102.05232
- 知見: 約150万通。ヒューリスティックで根拠を推定する Rationale Miner。合意で決まったか、決定権者の宣言で決まったかまで判別する
- 含意: 「誰がどう決めたか」を必須属性にする

### de Dieu, Liang, Shahin, Yang, Li 2024 — アーキテクチャ情報マイニングのマッピング研究
- "Mining Architectural Information: A Systematic Mapping Study", Empirical Software Engineering（採録とする記述と、掲載誌未確認とする記述がある）
- 書誌:原典（arXiv） / 内容:抄録
- URL: https://arxiv.org/abs/2212.13179
- 知見: 2006〜2022年の104研究。情報源は11種類で、最多はバージョン管理。手法95、ツール56
- 含意: Slack より先に PR・コミットを根拠の抽出元にする余地がある

### Shahbazian, Lee, Le, Brun, Medvidovic 2018 — 設計決定の復元
- "Recovering Architectural Design Decisions", ICSA 2018:95–104
- 書誌:原典 / 内容:抄録
- URL: https://www.cs.washington.edu/homes/brun/pubs/pubs/Shahbazian18icsa.pdf
- 知見: issue とコミットの対応付けから決定を復元する RecovAr。Hadoop と Struts で再現率75%、適合率77%

## アーキテクチャ侵食と陳腐化

### Li, Liang, Soliman, Avgeriou 2022 — アーキテクチャ侵食のマッピング研究
- "Understanding Software Architecture Erosion: A Systematic Mapping Study", J. Software: Evolution and Process
- 書誌:原典（arXiv） / 内容:抄録
- URL: https://arxiv.org/abs/2112.10934
- 知見: 73研究。侵食は違反の問題にとどまらず品質と進化に影響する。非技術的な原因が技術的な原因と同じくらい重要
- 含意: 人の入れ替わりなど組織要因を前提に設計する

### Le, Link, Shahbazian, Medvidovic 2018 — OSS のアーキテクチャ劣化
- "An Empirical Study of Architectural Decay in Open-Source Software", ICSA 2018:176–185
- 書誌:二次 / 内容:二次
- 知見: 8システム・421版。決定は追加・撤回・変更を繰り返し、ほとんど文書化されない（二次情報のみ）

## 確認できなかったもの

- Borrego, Morán, Palacio の knowledge vaporization に関する IST 論文: 見つからない。同グループの2018年博士論文（AK condensation、Slack タグ推薦ツール）は存在を確認
- Grudin "Evaluating Opportunities for Design Capture"（Moran & Carroll 編 "Design Rationale" 所収）: 収録のみ確認
- Hyun & Hurtado（2023頃）の決定トレーサビリティのマッピング研究: 掲載誌・巻号未確認
- QOC（MacLean et al. 1991）、DRL（Lee）の原典: 未検索
