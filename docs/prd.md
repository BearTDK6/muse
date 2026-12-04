# Company Poker Club — Product Requirement, UI/UX & Technical Design

> Source: GitHub issue [#1](https://github.com/BearTDK6/muse/issues/1) — "[Muse] INIT dự án, tạo issue càng nhỏ càng tốt" (Product Specification v1.0, MVP, 20 employees).
> This file is a verbatim copy of the issue body, kept in the repo so the spec travels with the code. Changes to the spec go through a PR, not by editing this file silently.

---

# Company Poker Club – Product Requirement, UI/UX & Technical Design

Product Specification v1.0MVP20 employees

Định hướng sản phẩm: Xây dựng một nền tảng Web Poker nội bộ dành cho công ty A, nơi 20 nhân viên có thể tham gia các giải đấu Texas Hold'em, được tự động chia bàn, thi đấu realtime, trò chuyện và cạnh tranh trên bảng xếp hạng.

Mình sẽ thiết kế theo hướng một sản phẩm có thể đưa trực tiếp cho UI/UX Designer, Frontend Developer và Backend Developer triển khai.

PokerEngine | Multiplayer Texas Holdem JavaScript Game by SmartConcept

Tournament leaderboard - Gaming Dashboard by Boris Batocanin for RAGEBITE on Dribbble

Poker Core — Gestão Inteligente de Torneios de Poker

## 1. Product Overview

### 1.1. Product Vision

Company Poker Club là một private multiplayer poker platform dành cho một tổ chức.

Không phải casino, không có giao dịch tiền thật. Đây là một social gaming platform sử dụng virtual chips và tournament points.

| Thuộc tính | Quyết định |
| --- | --- |
| Product name | Company Poker Club |
| Organization | Company A |
| Target users | 20 employees |
| Game | Texas Hold'em |
| Main mode | Tournament |
| Table capacity | 6 players |
| Max participants | 20 players |
| Platform | Web responsive |
| Game currency | Virtual chips |
| Language | English (có thể bổ sung tiếng Việt) |
| Visual style | Modern Minimal |
| Realtime | WebSocket |

### 1.2. Product Goals

Có 5 mục tiêu chính:

1. Nhân viên có thể tham gia giải đấu chỉ bằng một thao tác.
2. Hệ thống tự động chia người chơi thành các bàn.
3. Người chơi có thể thi đấu realtime với nhau.
4. Có leaderboard để theo dõi thành tích.
5. Tạo môi trường tương tác giữa đồng nghiệp qua chat.

### 1.3. Non-goals – Không nằm trong MVP

- Không có nạp hoặc rút tiền.
- Không có tiền cược quy đổi thành giá trị thật.
- Không có hệ thống marketplace.
- Không có betting với người ngoài công ty.
- Không cần mobile application riêng.
- Không cần AI Poker opponents.

# 2. User Roles & Permissions

Hệ thống có 3 nhóm người dùng.

| Role | Quyền hạn |
| --- | --- |
| Admin | Quản lý user, tournament, cấu hình game |
| Player | Join tournament, chơi game, chat |
| Spectator | Xem các trận đấu, không được tham gia hành động game |

### 2.1. Admin

Admin có thể:

- Tạo tournament.
- Chỉnh sửa tên và mô tả giải đấu.
- Thiết lập thời gian bắt đầu.
- Thiết lập số lượng người chơi.
- Thiết lập starting chips.
- Thiết lập blind levels.
- Bắt đầu, tạm dừng hoặc kết thúc tournament.
- Quản lý người chơi.
- Xem lịch sử trận đấu.
- Xử lý các sự cố disconnect.

### 2.2. Player

Player có thể:

- Login.
- Xem các tournament.
- Register tournament.
- Cancel registration trước khi bắt đầu.
- Join game.
- Thực hiện các hành động Poker.
- Chat trong tournament.
- Xem leaderboard.
- Xem profile và lịch sử chơi.

### 2.3. Spectator

- Xem trạng thái tournament.
- Xem bàn đang diễn ra.
- Xem leaderboard.
- Xem chat nếu được Admin cho phép.
- Không thể tham gia cược hoặc tác động đến game.

# 3. Sitemap – Cấu trúc website

COMPANY POKER CLUB

Application Root

Authentication

Login / Profile

Dashboard

Overview / Activities

Tournament

List / Detail / Register

Game Room

Table / Chat / Players

Leaderboard

Ranking / Statistics

Admin Panel

Management / Settings

### Danh sách route đề xuất

| Route | Màn hình | Access |
| --- | --- | --- |
| `/login` | Login | All |
| `/dashboard` | Dashboard | Authenticated |
| `/tournaments` | Tournament list | All users |
| `/tournaments/:id` | Tournament detail | All users |
| `/tournaments/:id/register` | Registration | Player |
| `/game/:tableId` | Poker table | Player / Spectator |
| `/leaderboard` | Leaderboard | All users |
| `/profile/:id` | Player profile | All users |
| `/admin` | Admin dashboard | Admin |
| `/admin/tournaments` | Tournament management | Admin |
| `/admin/users` | User management | Admin |

# 4. Core Feature Requirements

Đây là phần quan trọng nhất của PRD. Mình chia thành 6 module để team phát triển độc lập.

## Module 01 – Authentication & User Management

Mục tiêu: Chỉ nhân viên công ty A mới có thể tham gia hệ thống.

| ID | Requirement | Priority |
| --- | --- | --- |
| AUTH-01 | Login bằng email công ty | P0 |
| AUTH-02 | Logout | P0 |
| AUTH-03 | User profile | P0 |
| AUTH-04 | Avatar / nickname | P1 |
| AUTH-05 | Online / offline status | P1 |
| AUTH-06 | Admin quản lý tài khoản | P0 |

Business rules:

- Mỗi email chỉ có một tài khoản.
- Chỉ email được Admin whitelist mới được đăng nhập.
- Không cho phép đăng ký tài khoản công khai.
- User có trạng thái Active / Disabled.
- Mỗi user có một ID cố định.

Thông tin profile:

- User ID.
- Full name.
- Nickname.
- Avatar.
- Email.
- Department.
- Total tournaments.
- Total wins.
- Total points.

## Module 02 – Tournament Management

Core Feature P0Đây là module trung tâm của sản phẩm.

### Tournament lifecycle

1. Draft
   Admin tạo tournament và cấu hình.
2. Registration
   Người chơi đăng ký tham gia.
3. Check-in
   Người chơi xác nhận tham gia trước giờ bắt đầu.
4. Starting
   Hệ thống khóa danh sách, chia bàn và chuẩn bị game.
5. In Progress
   Tournament đang diễn ra.
6. Completed
   Xác định thứ hạng và cập nhật leaderboard.

Các trạng thái phụ có thể có: Cancelled, Paused.

### Tournament configuration

Admin có thể cấu hình:

| Setting | Giá trị mặc định đề xuất |
| --- | --- |
| Tournament name | Company Weekly Poker |
| Max participants | 20 |
| Min participants | 2 |
| Players per table | 6 |
| Starting chips | 10,000 |
| Small blind | 50 |
| Big blind | 100 |
| Registration deadline | Trước giờ bắt đầu |
| Game type | Texas Hold'em |
| Tournament type | Freezeout |
| Re-entry | Disabled |
| Late registration | Disabled |
| Blind increase | Mỗi 10 phút |

Các thông số trên là cấu hình MVP đề xuất, Admin có thể thay đổi.

### Automatic table balancing

Đây là một tính năng rất quan trọng khi có 20 người.

Hệ thống tự động chia người chơi vào các bàn, tránh trường hợp một bàn có quá đông người trong khi bàn khác quá ít.

Ví dụ với 20 người:

Tournament seating

20 registered

Table 01

# 5/6

Table 02

# 5/6

Table 03

# 5/6

Table 04

# 5/6

4 tables × 5 players. Đây là cách chia cân bằng phù hợp cho 20 người.

Quy tắc chia bàn:

- Tối đa 6 người/bàn.
- Các bàn có số người gần bằng nhau.
- Random vị trí ghế ban đầu.
- Mỗi bàn có một Dealer Button.
- Khi một người bị loại, cập nhật số lượng người chơi.
- Khi bàn có số người chênh lệch lớn, hệ thống cân bằng lại.
- Khi còn một bàn cuối cùng, chuyển tất cả người còn lại sang Final Table.

Ví dụ:

| Remaining players | Tables |
| --- | --- |
| 20 | 4 |
| 16 | 3 |
| 12 | 2 |
| 8 | 2 |
| 6 | 1 |
| 3 | 1 |
| 2 | 1 |
| 1 | Champion |

Lưu ý: Việc chuyển bàn phải diễn ra ở thời điểm an toàn giữa các hand, không chuyển người chơi giữa một hand đang diễn ra.

### Blind Structure

Đề xuất blind tăng dần để tournament không kéo dài quá lâu.

| Level | Small Blind | Big Blind | Duration |
| --- | --- | --- | --- |
| 1 | 50 | 100 | 10 min |
| 2 | 100 | 200 | 10 min |
| 3 | 150 | 300 | 10 min |
| 4 | 200 | 400 | 10 min |
| 5 | 300 | 600 | 10 min |
| 6 | 500 | 1,000 | 10 min |
| 7 | 750 | 1,500 | 10 min |
| 8 | 1,000 | 2,000 | 10 min |

Blind level phải được quản lý bởi tournament clock phía server, không phụ thuộc vào đồng hồ trình duyệt.

## Module 03 – Poker Game Engine

Core Feature P0Game sử dụng Texas Hold'em No-Limit.

### Game rules

Mỗi người chơi nhận hai lá bài riêng. Sau đó hệ thống lần lượt mở các lá bài chung:

1. Pre-flop.
2. Flop – 3 lá bài.
3. Turn – 1 lá bài.
4. River – 1 lá bài.
5. Showdown – xác định người chiến thắng.

### Player actions

| Action | Ý nghĩa |
| --- | --- |
| Fold | Bỏ bài |
| Check | Không cược thêm |
| Call | Theo mức cược |
| Bet | Đặt cược |
| Raise | Tăng cược |
| All-in | Đưa toàn bộ chip vào pot |

Các action cần được validate phía server theo luật Poker, không tin tưởng action gửi từ client.

### Game state

Một hand có các trạng thái:

text

```text
WAITING
   ↓
PRE_FLOP
   ↓
FLOP
   ↓
TURN
   ↓
RIVER
   ↓
SHOWDOWN
   ↓
HAND_COMPLETED
   ↓
NEXT_HAND
```

Nếu chỉ còn một người chơi chưa Fold, hand kết thúc ngay và người đó nhận pot mà không cần mở bài chung.

### Game interface

PokerEngine | Multiplayer Texas Holdem JavaScript Game by SmartConcept

[codecanyon.net](<https://codecanyon.net/item/pokerengine-premium-multiplayer-texas-holdem-poker-game/62199861?utm_source=chatgpt.com>)

Các thành phần bắt buộc:

| Component | Mô tả |
| --- | --- |
| Table Header | Tournament name, table number |
| Player Seats | 2–6 người |
| Player Cards | Bài riêng của người chơi |
| Community Cards | 5 lá bài chung |
| Pot | Tổng chip trong pot |
| Blind Info | Small / Big Blind |
| Dealer Button | Xác định dealer |
| Action Timer | Thời gian hành động |
| Action Panel | Fold / Check / Call / Raise |
| Chat Panel | Trò chuyện realtime |

### Action timer

Đề xuất:

- Mỗi lượt có 20 giây.
- Có thêm 10 giây extension nếu bật tính năng này.
- Hết giờ tự động Check nếu hợp lệ.
- Nếu không thể Check thì tự động Fold.
- Người mất kết nối có thời gian reconnect.
- Không cho phép gửi action hai lần cho cùng một lượt.

Đây là các quy tắc cần được định nghĩa rõ trong game engine và kiểm thử kỹ.

## Module 04 – Chat System

Core Feature P0Chat là một trong ba ưu tiên chính của dự án.

### Hai loại chat

A. Table Chat

Chỉ người ở cùng một bàn nhìn thấy.

- Text message.
- Emoji.
- System notification.
- Player join / leave.
- Hand winner notification.

B. Tournament Chat

Tất cả người chơi trong tournament có thể nhìn thấy.

- General messages.
- Tournament announcements.
- Admin notifications.
- Player eliminated notifications.

### Chat UI

Orizon - Game Streaming UI/UX Project :: Behance

[behance.net](<https://www.behance.net/gallery/154977085/Orizon-Game-Streaming-UIUX-Project?utm_source=chatgpt.com>)

### Chat requirements

| ID | Requirement |
| --- | --- |
| CHAT-01 | Send / receive realtime messages |
| CHAT-02 | Display sender avatar |
| CHAT-03 | Display timestamp |
| CHAT-04 | Message history |
| CHAT-05 | System notifications |
| CHAT-06 | Admin mute user |
| CHAT-07 | Message length limit |
| CHAT-08 | Basic anti-spam rate limit |

Important: Chat phải tách biệt với luồng game. Nếu chat server lỗi, người chơi vẫn tiếp tục được ván Poker.

Một quy tắc công bằng nên áp dụng: Table Chat không hiển thị cho người đã bị loại nếu họ chuyển sang chế độ spectator, và không cho phép truyền thông tin về bài riêng giữa các bàn.

## Module 05 – Leaderboard & Ranking

Core Feature P0Leaderboard cần có hai loại:

### A. Tournament Leaderboard

Xếp hạng người chơi trong giải đấu hiện tại.

Screenshots - CoreNuc Poker League Manager

[mthomps19692003.github.io](<https://mthomps19692003.github.io/corenuc-home-poker-director-site/screenshots.html?utm_source=chatgpt.com>)

| Rank | Player | Status | Points |
| --- | --- | --- | --- |
| 1 | Player A | Champion | 100 |
| 2 | Player B | Runner-up | 80 |
| 3 | Player C | Eliminated | 65 |
| 4 | Player D | Eliminated | 55 |
| 5 | Player E | Eliminated | 45 |

### B. Global Leaderboard

Tổng hợp kết quả qua nhiều tournament.

Các chỉ số:

- Total tournaments.
- Total wins.
- Total points.
- Top 3 finishes.
- Best finish.
- Current rank.

### Ranking algorithm

Mình đề xuất dùng điểm theo thứ hạng thay vì tổng số chip thắng.

| Final rank | Points |
| --- | --- |
| 1 | 100 |
| 2 | 80 |
| 3 | 65 |
| 4 | 55 |
| 5–6 | 45 |
| 7–10 | 30 |
| 11–15 | 20 |
| 16–20 | 10 |

Lưu ý:

- Điểm chỉ được cộng sau khi tournament Completed.
- Không cộng điểm khi người chơi rời bàn hoặc disconnect.
- Mỗi tournament chỉ ghi nhận kết quả một lần.
- Leaderboard phải có lịch sử và hỗ trợ truy xuất kết quả cũ.

Đối với người bằng hạng, cần có quy tắc tie-break rõ ràng, ưu tiên vị trí bị loại muộn hơn, sau đó xét các tiêu chí phụ đã được công bố trước giải.

## Module 06 – Admin Dashboard

Poker Core — Gestão Inteligente de Torneios de Poker

[pokercore.com.br](<https://www.pokercore.com.br/?utm_source=chatgpt.com>)

Admin Dashboard có các thành phần:

- Total employees.
- Online users.
- Active tournaments.
- Completed tournaments.
- Current participants.
- Total games played.

Admin có thể:

- Create tournament.
- Edit tournament.
- Start / pause / resume.
- Cancel tournament.
- View active tables.
- View player status.
- Kick hoặc mute user theo chính sách.
- Review game logs.
- View tournament history.

# 5. UI/UX Design Specification

## 5.1. Design direction

Mình đề xuất phong cách Minimal Dark Gaming Dashboard.

Không nên sử dụng giao diện casino quá nhiều ánh sáng, hiệu ứng hoặc màu vàng. Sản phẩm này hướng đến nhân viên văn phòng nên cần cảm giác hiện đại, sạch và dễ dùng.

Color palette

Background#101713

Surface#18231D

Primary#267A54

Text#D6E7DA

Semantic colors

Success / ActiveWarning / TimerDanger / FoldInformation

Typography

- Inter: Primary font.
- Font weight 400: Body.
- Font weight 500: Navigation.
- Font weight 600: Heading.
- Tabular numbers: Chips, timer, rankings.

## 5.2. Main Layout

Desktop layout:

♠ Company Poker Club

Online

NAVIGATIONDashboard

Tournaments

Game Room

Leaderboard

Profile

WELCOME BACKDashboard

# 20

Company members

Next Tournament

Registration open## Weekly Championship

20 players maximum

RANK#03

POINTS245

Concept layout – desktop dashboard, không phải giao diện production.

## 5.3. Screen-by-screen UX

### Screen 1: Dashboard

Mục đích: Người dùng nhìn thấy ngay giải đấu sắp tới và trạng thái của mình.

Thứ tự nội dung:

1. Welcome message.
2. Next tournament.
3. Register / View tournament.
4. My statistics.
5. Recent tournaments.
6. Global leaderboard preview.
7. Online members.

### Screen 2: Tournament Detail

Tournament Platform — Run Esports Events at Any Scale

[squid.gg](<https://squid.gg/en/platform/tournament?utm_source=chatgpt.com>)

Nội dung:

- Tournament name.
- Description.
- Date / Time.
- Registration status.
- Participants: 15/20.
- Starting chips.
- Blind structure.
- Tournament rules.
- Registered players.
- Join Tournament button.

UX rule: Khi đã đăng ký, nút Join Tournament đổi thành Registered. Khi đã bắt đầu, người chơi được chuyển sang Game Room.

### Screen 3: Tournament Waiting Room

Đây là màn hình trước khi giải đấu bắt đầu.

Jogue Jogo do Impostor online | Crie ou entre em uma sala

[impostergame.net](<https://impostergame.net/pt-br/play?utm_source=chatgpt.com>)

Hiển thị:

- Danh sách người tham gia.
- Ready / Not ready.
- Countdown.
- Tournament settings.
- Chat.
- Admin announcement.

### Screen 4: Poker Table

Đây là màn hình cần được ưu tiên thiết kế và prototype kỹ nhất.

SparringPoker — Offline Poker Training

[sparringpoker.com](<https://sparringpoker.com/?utm_source=chatgpt.com>)

Layout đề xuất:

Weekly Championship

Table 02 · Level 3

👤

Player A8,500

👤

Player B12,000

K♠

8♥

4♣

J♦

2♠

CURRENT POT# 2,400

👤

Player C

👤

YOU

👤

Player D

BLINDS 150 / 300YOUR TURN · 20s

FOLD

CHECK

CALL

Chat

4 online

Player A: Good luck everyone\!Player B: Let's go\!

Wireframe minh họa cấu trúc bàn chơi. Các nút trong hình chỉ để minh họa, chưa kết nối game engine.

UX priority:

- Bài riêng phải rõ và dễ nhìn.
- Chip balance và pot phải nổi bật.
- Nút action dễ click.
- Chat không che khuất bàn chơi.
- Timer phải dễ nhận biết.
- Không sử dụng animation quá nhiều gây mất tập trung.

### Screen 5: Leaderboard

GamiGrove — Gamification Platform for Warehouse Operations

[gamigrove.com](<https://gamigrove.com/?utm_source=chatgpt.com>)

Có 3 tab:

- Current Tournament.
- Monthly Ranking.
- All Time Ranking.

Có bộ lọc theo:

- Tournament.
- Month.
- Department.

### Screen 6: Profile

- Avatar.
- Name.
- Department.
- Total tournament.
- Wins.
- Win rate.
- Points.
- Recent achievements.

# 6. Main User Flows

## Flow A – Tham gia tournament

mermaid

```mermaid
flowchart TD
    A[Login] --> B[Dashboard]
    B --> C[Tournament List]
    C --> D[Select Tournament]
    D --> E[View Tournament Detail]
    E --> F{Registration Open?}
    F -->|Yes| G[Register]
    F -->|No| H[View Status]
    G --> I[Waiting Room]
    I --> J[Check-in]
    J --> K[Wait for Start]
    K --> L[Game Room]
```

## Flow B – Chơi game

mermaid

```mermaid
flowchart TD
    A[Game Room] --> B[Assign Table]
    B --> C[Wait for Hand]
    C --> D[Receive Cards]
    D --> E[Player Turn]
    E --> F{Player Action}
    F -->|Fold| G[Folded]
    F -->|Check/Call| H[Continue]
    F -->|Bet/Raise| I[Update Pot]
    F -->|All-in| J[All-in]
    G --> K[Hand Resolution]
    H --> K
    I --> K
    J --> K
    K --> L[Next Hand / Elimination]
    L --> M{Tournament Complete?}
    M -->|No| C
    M -->|Yes| N[Final Ranking]
```

## Flow C – Tournament completion

1. Xác định người cuối cùng còn chip.
2. Đóng tournament.
3. Ghi nhận kết quả.
4. Tính points.
5. Cập nhật global leaderboard.
6. Hiển thị champion.
7. Lưu lịch sử tournament.

# 7. Technical Architecture

## 7.1. Recommended Tech Stack

Với quy mô 20 người, mình đề xuất Modular Monolith kết hợp Realtime Game Server, thay vì microservices.

Lý do: dễ phát triển, ít chi phí vận hành, dễ debug và vẫn đủ khả năng mở rộng.

## System Architecture

Web Client

Next.js · React · TypeScript · Tailwind CSS

REST API + WebSocket

Backend Application

NestJS / Node.js

Auth Module

User Module

Tournament Module

Leaderboard Module

Chat Module

Game Module

PostgreSQL

Persistent data

Redis

Realtime state / PubSub

Deployment: Docker + Cloud hosting

### Frontend

| Technology | Purpose |
| --- | --- |
| Next.js | Web framework |
| React | UI components |
| TypeScript | Type safety |
| Tailwind CSS | Styling |
| Zustand | Client state |
| TanStack Query | API state |
| Socket.IO Client | Realtime |
| Framer Motion | UI animation |

### Backend

| Technology | Purpose |
| --- | --- |
| NestJS | Backend framework |
| Node.js | Runtime |
| Socket.IO | Realtime communication |
| PostgreSQL | Main database |
| Prisma | ORM |
| Redis | Realtime state / PubSub |
| JWT | Authentication |
| Zod / class-validator | Validation |

### Infrastructure

- Docker.
- Nginx hoặc managed load balancer.
- Managed PostgreSQL.
- Managed Redis.
- Cloud hosting.
- GitHub Actions CI/CD.
- Sentry hoặc tương đương để theo dõi lỗi.

Lưu ý: Redis có thể chưa cần thiết trong bản đầu nếu chỉ chạy một game server instance. Tuy nhiên, nên thiết kế interface để bổ sung Redis khi cần mở rộng.

## 7.2. Backend Modules

Đề xuất chia codebase như sau:

text

```text
src/
├── auth/
│   ├── auth.controller.ts
│   ├── auth.service.ts
│   └── auth.guard.ts
│
├── users/
│   ├── users.controller.ts
│   ├── users.service.ts
│   └── users.repository.ts
│
├── tournaments/
│   ├── tournaments.controller.ts
│   ├── tournaments.service.ts
│   ├── registration.service.ts
│   ├── seating.service.ts
│   └── blind-level.service.ts
│
├── game/
│   ├── game.gateway.ts
│   ├── game-engine.service.ts
│   ├── hand-evaluator.service.ts
│   ├── deck.service.ts
│   ├── betting.service.ts
│   ├── pot-manager.service.ts
│   └── game-state.service.ts
│
├── chat/
│   ├── chat.gateway.ts
│   └── chat.service.ts
│
├── leaderboard/
│   ├── leaderboard.controller.ts
│   └── leaderboard.service.ts
│
├── admin/
│   ├── admin.controller.ts
│   └── admin.service.ts
│
└── common/
    ├── guards/
    ├── filters/
    ├── interceptors/
    └── events/
```

Nên tách `game-engine` khỏi NestJS controllers và Socket Gateway để business logic có thể được unit test độc lập.

# 8. Database Design

Mình đề xuất PostgreSQL với khoảng 12 bảng chính cho MVP.

## 8.1. Entity Relationship Diagram

mermaid

```mermaid
erDiagram
    USERS ||--o{ TOURNAMENT_REGISTRATIONS : registers
    TOURNAMENTS ||--o{ TOURNAMENT_REGISTRATIONS : contains
    TOURNAMENTS ||--o{ POKER_TABLES : creates
    POKER_TABLES ||--o{ TABLE_SEATS : contains
    USERS ||--o{ TABLE_SEATS : occupies
    TOURNAMENTS ||--o{ TOURNAMENT_RESULTS : produces
    USERS ||--o{ TOURNAMENT_RESULTS : earns
    POKER_TABLES ||--o{ HANDS : plays
    HANDS ||--o{ GAME_ACTIONS : records
    USERS ||--o{ GAME_ACTIONS : performs
    TOURNAMENTS ||--o{ CHAT_MESSAGES : has
    USERS ||--o{ CHAT_MESSAGES : sends
    USERS ||--o{ USER_POINTS : accumulates
```

## 8.2. Main Tables

### `users`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| email | VARCHAR | Company email |
| full\_name | VARCHAR | Full name |
| nickname | VARCHAR | Display name |
| avatar\_url | TEXT | Avatar |
| department | VARCHAR | Department |
| role | ENUM | ADMIN / PLAYER |
| status | ENUM | ACTIVE / DISABLED |
| created\_at | TIMESTAMP | Created time |

### `tournaments`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| name | VARCHAR | Tournament name |
| description | TEXT | Description |
| status | ENUM | Lifecycle status |
| max\_players | INT | Maximum players |
| starting\_chips | INT | Initial chips |
| small\_blind | INT | Initial SB |
| big\_blind | INT | Initial BB |
| blind\_interval | INT | Minutes |
| starts\_at | TIMESTAMP | Start time |
| created\_by | UUID | Admin |
| created\_at | TIMESTAMP | Created time |

### `tournament_registrations`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| tournament\_id | UUID | Tournament |
| user\_id | UUID | Player |
| status | ENUM | Registered / Checked-in / Cancelled |
| registered\_at | TIMESTAMP | Registration time |

Unique constraint: `(tournament_id, user_id)`.

### `poker_tables`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| tournament\_id | UUID | Tournament |
| table\_number | INT | Table number |
| status | ENUM | Waiting / Playing / Closed |
| current\_hand\_id | UUID | Current hand |
| created\_at | TIMESTAMP | Created time |

### `table_seats`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| table\_id | UUID | Poker table |
| user\_id | UUID | Player |
| seat\_number | INT | Seat position |
| chip\_balance | BIGINT | Current chips |
| is\_active | BOOLEAN | Active status |

### `hands`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| table\_id | UUID | Table |
| hand\_number | INT | Hand sequence |
| dealer\_position | INT | Dealer seat |
| community\_cards | JSONB | Board cards |
| pot\_amount | BIGINT | Total pot |
| status | ENUM | Hand state |
| started\_at | TIMESTAMP | Start |
| completed\_at | TIMESTAMP | End |

### `game_actions`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| hand\_id | UUID | Hand |
| user\_id | UUID | Player |
| action\_type | ENUM | Fold / Check / Call / Raise / All-in |
| amount | BIGINT | Action amount |
| sequence | INT | Action sequence |
| created\_at | TIMESTAMP | Action time |

### `tournament_results`

| Column | Type | Description |
| --- | --- | --- |
| id | UUID | Primary key |
| tournament\_id | UUID | Tournament |
| user\_id | UUID | Player |
| final\_rank | INT | Final rank |
| final\_chips | BIGINT | Remaining chips |
| points\_earned | INT | Ranking points |
| created\_at | TIMESTAMP | Result time |

### Các bảng bổ sung

| Table | Purpose |
| --- | --- |
| `chat_messages` | Chat history |
| `blind_levels` | Blind configuration |
| `user_points` | Global leaderboard |
| `audit_logs` | Admin actions / system audit |

## 8.3. Data Integrity

Một số quy tắc cần bắt buộc:

- Unique email.
- Unique seat number trong mỗi table.
- Một user không thể có hai vị trí active trong cùng tournament.
- Không cho phép chip balance âm.
- Không cập nhật kết quả tournament nhiều lần.
- Lưu lịch sử game action.
- Lưu version của game state.
- Các thao tác cập nhật chip phải có transaction.

# 9. Realtime WebSocket Design

Realtime là thành phần quan trọng nhất để nhiều người chơi cùng một lúc.

Mình đề xuất sử dụng Socket.IO.

## 9.1. Connection flow

text

```text
User Login
    ↓
Get JWT Token
    ↓
Connect WebSocket
    ↓
Validate JWT
    ↓
Join Tournament Room
    ↓
Join Table Room
    ↓
Receive Game State
    ↓
Play Realtime
```

## 9.2. Event naming

### Client → Server

| Event | Description |
| --- | --- |
| `tournament:register` | Register tournament |
| `tournament:checkin` | Check in |
| `game:join_table` | Join table |
| `game:action` | Submit game action |
| `game:reconnect` | Reconnect |
| `chat:send` | Send message |
| `chat:typing` | Typing status |

### Server → Client

| Event | Description |
| --- | --- |
| `tournament:updated` | Tournament update |
| `tournament:started` | Tournament started |
| `game:state` | Current game state |
| `game:hand_started` | New hand |
| `game:action_updated` | Action update |
| `game:community_cards` | Board update |
| `game:hand_completed` | Hand result |
| `game:player_eliminated` | Player eliminated |
| `game:table_balanced` | Table redistribution |
| `chat:new_message` | New chat message |
| `leaderboard:updated` | Ranking update |

## 9.3. Game State Synchronization

Điểm kiến trúc cần thống nhất:

Server authoritative – Server là nguồn sự thật duy nhất.

- Client gửi action.
- Server xác thực người chơi.
- Server xác thực lượt chơi.
- Server kiểm tra số chip và luật chơi.
- Server xử lý action.
- Server cập nhật game state.
- Server phát broadcast cho những người liên quan.

Không cho phép client tự gửi kết quả thắng thua hoặc bài của người khác.

### Private vs Public State

Game state cần được chia thành hai loại:

| State | Visibility |
| --- | --- |
| Community cards | All players |
| Player nickname | All players |
| Chip balance | All players |
| Current pot | All players |
| Own hole cards | Owner only |
| Other players' hole cards | Hidden until showdown |
| Internal deck order | Server only |
| Server random seed | Server only |

Đây là yêu cầu bảo mật rất quan trọng.

## 9.4. Disconnect & Reconnect

Một nhân viên có thể:

- Tắt browser.
- Refresh page.
- Mất Wi-Fi.
- Chuyển sang tab khác.

Hệ thống cần:

1. Giữ trạng thái tournament ở server.
2. Không reset chip khi disconnect.
3. Cho phép reconnect bằng session hợp lệ.
4. Gửi snapshot game state mới nhất.
5. Không replay các action đã xử lý.
6. Tự xử lý lượt nếu hết timer.

# 10. Security & Fairness Requirements

Vì đây là game có tính cạnh tranh, cần bảo vệ cả tài khoản lẫn tính công bằng.

| Area | Requirement |
| --- | --- |
| Authentication | JWT/session secure |
| Authorization | Role-based access control |
| WebSocket | Validate session và room permissions |
| Game Logic | Server authoritative |
| Card Randomness | Cryptographically secure RNG |
| Data | TLS in transit, encryption at rest |
| Database | Parameterized queries / ORM |
| Chat | Rate limiting và input sanitization |
| Admin | Audit log |
| Anti-cheat | Không để client quyết định kết quả |

Một số yêu cầu bổ sung:

- Sử dụng CSPRNG từ hệ thống server để shuffle deck.
- Không gửi deck order xuống client.
- Không cho phép sửa chip balance từ API client.
- Dùng idempotency key hoặc action sequence để chống xử lý lặp.
- Ghi lại các thay đổi game state quan trọng.
- Không lưu password dạng plain text.
- Không để admin sửa kết quả mà không có audit record.

# 11. API Specification

Đề xuất REST API cho các nghiệp vụ không yêu cầu realtime.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/auth/login` | Login |
| GET | `/api/users/me` | Current user |
| GET | `/api/tournaments` | List tournaments |
| POST | `/api/tournaments` | Create tournament |
| GET | `/api/tournaments/:id` | Detail |
| POST | `/api/tournaments/:id/register` | Register |
| POST | `/api/tournaments/:id/checkin` | Check-in |
| GET | `/api/tournaments/:id/players` | Participants |
| GET | `/api/tournaments/:id/leaderboard` | Tournament ranking |
| GET | `/api/leaderboard/global` | Global ranking |
| GET | `/api/users/:id/statistics` | Player statistics |
| GET | `/api/tables/:id/history` | Table history |
| POST | `/api/admin/tournaments/:id/start` | Start |
| POST | `/api/admin/tournaments/:id/pause` | Pause |
| POST | `/api/admin/tournaments/:id/resume` | Resume |

Các endpoint quản trị phải được bảo vệ bởi Admin Guard.

# 12. Non-functional Requirements

Đề xuất các mục tiêu chất lượng cho MVP:

| Category | Target |
| --- | --- |
| Concurrent users | 20–50 |
| Realtime event latency | Target dưới 200ms trong điều kiện mạng bình thường |
| Page load | Target dưới 3 giây |
| Game action processing | Target dưới 100ms không tính network |
| Availability | Target 99.5% |
| Responsive | Desktop, tablet, mobile |
| Browser | Chrome, Edge, Safari |
| Data backup | Daily |
| Logging | Application + Game events |

Các con số này là mục tiêu thiết kế, không phải cam kết hiệu năng trước khi benchmark.

# 13. Testing Strategy & Acceptance Criteria

Trước khi release, cần test theo 4 nhóm.

## 13.1. Functional Testing

| Test case | Expected result |
| --- | --- |
| Login bằng email hợp lệ | Login thành công |
| Login email ngoài whitelist | Bị từ chối |
| Register tournament | Registration thành công |
| Register lần 2 | Không tạo duplicate |
| Tournament đủ 20 người | Không nhận thêm người |
| Start tournament | Tự động chia bàn |
| Player Fold | Action được xử lý |
| Player All-in | Chip được cập nhật chính xác |
| Player disconnect | Có thể reconnect |
| Tournament complete | Xác định đúng champion |
| Leaderboard | Cập nhật đúng điểm |
| Chat | Message được nhận realtime |

## 13.2. Game Engine Testing

Đây là phần cần nhiều unit test nhất:

- Kiểm tra thứ tự bài.
- Kiểm tra thứ hạng 5-card poker hands.
- Kiểm tra best hand từ 7 lá.
- Kiểm tra side pots.
- Kiểm tra split pot.
- Kiểm tra dealer position.
- Kiểm tra blind rotation.
- Kiểm tra betting rounds.
- Kiểm tra all-in.
- Kiểm tra showdown.
- Kiểm tra elimination.

## 13.3. Realtime Testing

Mô phỏng 20 người kết nối cùng lúc:

- 20 người login.
- 20 người register.
- 20 người cùng vào tournament.
- 4 bàn chơi cùng lúc.
- Chat đồng thời.
- Disconnect / reconnect.
- Refresh trình duyệt trong lúc chơi.

## 13.4. Acceptance Criteria – Definition of Done

MVP được xem là hoàn thành khi:

- [ ]20 nhân viên có thể login.
- [ ]Admin có thể tạo tournament.
- [ ]20 người có thể đăng ký.
- [ ]Hệ thống chia thành các bàn tối đa 6 người.
- [ ]Các bàn chơi độc lập nhưng thuộc cùng tournament.
- [ ]Game chạy đúng luật Texas Hold'em.
- [ ]Không có hai người cùng hành động trong một lượt.
- [ ]Game state được đồng bộ realtime.
- [ ]Disconnect không làm mất trạng thái người chơi.
- [ ]Chat realtime hoạt động.
- [ ]Tournament có thể kết thúc tự động.
- [ ]Champion được xác định chính xác.
- [ ]Global leaderboard được cập nhật.
- [ ]Admin có thể xem lịch sử tournament.

# 14. Development Roadmap

Mình đề xuất triển khai trong khoảng 6 tuần với một team nhỏ.

## 6-week MVP roadmap

1. Week 1 – Product & Foundation
   Foundation- Finalize PRD.
   - UI/UX design.
   - Database schema.
   - Setup Next.js / NestJS.
   - Authentication.
2. Week 2 – Tournament System
   - Admin tournament CRUD.
   - Registration.
   - Waiting room.
   - Check-in.
   - Automatic table assignment.
3. Week 3 – Poker Game Engine
   - Texas Hold'em logic.
   - Card evaluator.
   - Betting rounds.
   - Pot manager.
   - Game state.
4. Week 4 – Realtime Gameplay
   - Socket.IO.
   - Poker table UI.
   - Realtime synchronization.
   - Reconnect.
   - Action timer.
5. Week 5 – Chat & Leaderboard
   - Table chat.
   - Tournament chat.
   - Tournament ranking.
   - Global leaderboard.
   - Game history.
6. Week 6 – QA & Deployment
   - Game engine testing.
   - Multiplayer testing.
   - Security testing.
   - Bug fixing.
   - Production deployment.

### Team composition đề xuất

| Position | Quantity | Responsibility |
| --- | --- | --- |
| Product Owner / BA | 1 | Requirement |
| UI/UX Designer | 1 | Design |
| Frontend Developer | 1 | Web UI |
| Backend Developer | 2 | API + Game Engine |
| QA Engineer | 1 | Testing |

Có thể tinh gọn hơn nếu developer có khả năng full-stack, nhưng không nên bỏ qua kiểm thử game engine.

# 15. MVP vs Version 2

Để tránh scope creep, mình đề xuất chia roadmap sản phẩm thành 2 phiên bản.

| Feature | MVP | V2 |
| --- | --- | --- |
| Login | Yes |  |
| User profile | Yes |  |
| Tournament | Yes |  |
| Automatic table balancing | Yes |  |
| Texas Hold'em | Yes |  |
| Realtime multiplayer | Yes |  |
| Tournament leaderboard | Yes |  |
| Global leaderboard | Yes |  |
| Chat | Yes |  |
| Game history | Yes |  |
| Achievements |  | Later |
| Department competition |  | Later |
| Spectator mode |  | Later |
| Custom avatars |  | Later |
| Tournament statistics |  | Later |
| Weekly missions |  | Later |

# 16. Những quyết định sản phẩm cần chốt trước khi code

Có 5 điểm mình nghĩ cần quyết định sớm, bởi chúng ảnh hưởng trực tiếp đến Game Engine và Database.

## Product configuration

1. Một tournament nên kéo dài bao lâu?

30 phút – Quick Tournament

45-60 phút 45–60 phút – Recommended

90 phút – Long Tournament

2. Blind tăng sau bao lâu?

5 phút

10 phút 10 phút – Recommended

15 phút

3. Ai được quyền bắt đầu tournament?

Admin manually starts Admin chủ động Start

Tự động Start theo lịch

Cả hai

4. Khi người chơi mất kết nối?

30 giây

60 giây 60 giây – Recommended

120 giây

5. Cách tính điểm Global Leaderboard?

Fixed ranking points Điểm cố định theo thứ hạng

Điểm dựa trên số chip cuối cùng

ELO Rating theo kết quả thi đấu

 Chốt cấu hình MVP

## 17. Đề xuất cuối cùng của mình

Mình khuyên Company Poker Club nên ra mắt theo cấu hình:

# Company Weekly Championship

Recommended MVP configuration# 20

Max players

# 6

Max players/table

# 4

Initial tables

# 60'

Target game duration

Gameplay

- Texas Hold'em No-Limit.
- Freezeout Tournament.
- Starting chips: 10,000.
- Blind increase: 10 minutes.
- Action timer: 20 seconds.
- Reconnect grace: 60 seconds. Competition
- Weekly tournament.
- Fixed ranking points.
- Global leaderboard.
- Monthly Champion. Social
- Table Chat.
- Tournament Chat.
- Player profiles.

Một lưu ý quan trọng về thời lượng: 60 phút là mục tiêu để thử nghiệm, không phải thời lượng được bảo đảm. Với 20 người, số hand, thời gian suy nghĩ, tốc độ loại người chơi và cấu trúc blind đều ảnh hưởng đến thời gian kết thúc.

### Deliverables tiếp theo nên tạo

Mình đề xuất bước tiếp theo là chuyển tài liệu này thành một bộ tài liệu triển khai thực tế gồm:

1. Figma-ready UI Specification: Chi tiết từng màn hình, component, spacing, color, responsive.
2. Complete Database Schema: Prisma schema, enums, relations, indexes.
3. Backend API Contract: Request/response JSON và WebSocket event payload.
4. Poker Game Engine Specification: State machine, betting rules, hand evaluation, side pot, elimination.
5. Development Task Breakdown: Chia ticket cho Frontend, Backend và QA theo từng sprint.

Trong đó, mình ưu tiên làm rõ Poker Game Engine Specification trước, vì đây là phần phức tạp nhất và quyết định tính chính xác, công bằng của toàn bộ sản phẩm.