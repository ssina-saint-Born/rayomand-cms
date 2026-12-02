# خودکارسازی و MCP

رایومند CMS همراه با یک سرور MCP (Model Context Protocol) عرضه می‌شود که به
ایجنت‌های هوش مصنوعی — **Qoder، Claude Desktop، Codex، DeepSeek** و هر چیزی که
MCP را بفهمد — اجازه می‌دهد کل کارستان را کنترل کنند. این سرور همراه خود CMS
نصب می‌شود (`./install.sh` یا سرویس `mcp` در Docker) و هیچ اطلاعات ورود پیش‌فرض
همراه آن نیست: توکن را خودتان در استودیو می‌سازید.

## معماری

```
ایجنت شما (Qoder / Claude / Codex / DeepSeek)
  │  MCP ▸ stdio روی کامپیوتر شما  ·  یا ▸ Streamable HTTP
  ▼
rayomand-mcp  ── توکن Bearer از نوع rma_ ──▶  REST API سی‌ام‌اس  ──▶  PostgreSQL
                                          └── هر فراخوان در لاگ ممیزی استودیو ثبت می‌شود
```

دو حالت اجرا:

| حالت | چه زمانی | چگونه |
| --- | --- | --- |
| **stdio** | ایجنت روی کامپیوتر شما اجرا می‌شود (اکثر ایجنت‌ها) | `node mcp/dist/index.js stdio` |
| **Streamable HTTP** | ایجنت راه دور است، یا سرویس همراه نصب‌کننده را نصب کرده‌اید | `127.0.0.1:8077/mcp` (قبل از انتشار عمومی، پشت Nginx/Caddy با TLS بگذارید) |

## ۱. ساخت توکن

با حساب **مدیر** به استودیو بروید و **خودکارسازی و MCP** را باز کنید
(`/studio/mcp`). در بخش *توکن ایجنت‌ها*:

۱. نامی به نام ایجنت بگذارید (`Claude`، `Codex` و …).
۲. **دسترسی‌های** مورد نیازش را انتخاب کنید؛ اول محدود شروع کنید.
۳. مدت اعتبار را تعیین کنید (پیش‌فرض ۹۰ روز).
۴. **ساخت توکن** را بزنید و توکن را کپی کنید — تنها یک بار نمایش داده می‌شود و
   فقط به‌صورت هش SHA-256 ذخیره می‌شود.

توکن‌ها هر زمان قابل ابطال‌اند و ایجنتی که توکنش باطل شده باشد فوراً دسترسی را از
دست می‌دهد. همهٔ فراخوان‌ها با نام ابزار، مسیر، نتیجه، مدت و نام ایجنت در
*گزارش فعالیت* ثبت می‌شوند.

### دسترسی‌ها (Scopes)

الگوی `resource:action` است که `action` یکی از `read`، `write` یا `*` است؛
به‌علاوهٔ `*` سراسری.

| دسترسی | چه چیزی می‌دهد |
| --- | --- |
| `system:read` | سلامت، نسخه، هویت |
| `content:read` / `content:write` | نوشته‌ها، برگه‌ها، دسته‌ها، برچسب‌ها، جست‌وجو |
| `media:read` / `media:write` | کتابخانه، بارگذاری، فشرده‌سازی، حذف |
| `commerce:read` / `commerce:write` | محصولات، سفارش‌ها، مشتریان، کوپن‌ها، گزارش‌ها، تیکت‌ها |
| `assembly:read` / `assembly:write` | انجمن‌ها، موضوع‌ها، پاسخ‌ها، نظارت |
| `learning:read` / `learning:write` | دوره‌ها، بخش‌ها، درس‌ها، پیشرفت |
| `discovery:read` / `discovery:write` | ریدایرکت‌ها، برنامه‌ها، تحلیل سئو، تنظیمات جست‌وجو |
| `mail:read` / `mail:write` | تنظیمات میل، پیام‌ها، ارسال |
| `sms:write` | ارسال پیامک از طریق درگاه تنظیم‌شده |
| `users:read` / `users:write` | حساب‌های کاربری |
| `settings:read` / `settings:write` | تنظیمات سایت، زبان‌ها، پوسته‌ها |

ابزار `api.request` به دسترسی سراسری `*` نیاز دارد.

## ۲. اتصال ایجنت

تب *اتصال ایجنت* در استودیو قطعه‌های آمادهٔ کپی‌پیست را نشان می‌دهد.

### Qoder / Claude Desktop / Codex / DeepSeek (stdio)

```json
{
  "mcpServers": {
    "rayomand-cms": {
      "command": "node",
      "args": ["/opt/rayomand/mcp/dist/index.js", "stdio"],
      "env": {
        "RAYOMAND_URL": "https://cms.example.com",
        "RAYOMAND_TOKEN": "rma_توکن_خود_را_اینجا_بگذارید"
      }
    }
  }
}
```

در ویندوز از مسیر مطلق به `mcp\dist\index.js` استفاده کنید، یا در حالت توسعه
`npm --prefix mcp run dev` را اجرا کنید.

### ایجنت راه دور (Streamable HTTP)

```json
{
  "mcpServers": {
    "rayomand-cms": {
      "url": "https://cms.example.com/mcp",
      "headers": { "Authorization": "Bearer rma_توکن_خود_را_اینجا_بگذارید" }
    }
  }
}
```

نمونهٔ reverse proxy (Caddy)، چون سرویس همراه‌داده‌شده فقط روی لوپ‌بک گوش می‌دهد:

```
cms.example.com {
    handle_path /mcp* {
        reverse_proxy 127.0.0.1:8077
    }
}
```

## ۳. متغیرهای محیطی

| متغیر | پیش‌فرض | معنا |
| --- | --- | --- |
| `RAYOMAND_URL` | — | نشانی پایهٔ CMS (الزامی) |
| `RAYOMAND_TOKEN` | — | توکن MCP ساخته‌شده در استودیو (الزامی) |
| `RAYOMAND_TIMEOUT_MS` | `20000` | مهلت هر درخواست |
| `RAYOMAND_RATE_PER_MINUTE` | `60` | تعداد فراخوان مجاز در دقیقه |
| `MCP_HOST` / `MCP_PORT` | `127.0.0.1` / `8077` | نشانی گوش‌دهی HTTP |
| `MCP_ALLOW_INSECURE=1` | خاموش | اجازهٔ `http://` روی میزبان غیرمحلی |

توکن تنها از طریق `https://` یا روی میزبان `localhost`/`127.0.0.1` با `http://`
فرستاده می‌شود؛ بیشتر از آن رد می‌شود تا توکن لو نرود.

## قواعد ایمنی که سرور اعمال می‌کند

- **بدون دسترسی، فراخوانی نیست.** توکن بی‌`content:write` نمی‌تواند منتشر کند.
- **ابزارهای مخرب به `confirm: true` نیاز دارند**؛ بدون آن خطای
  `CONFIRM_REQUIRED` می‌گیرید و هیچ اتفاقی نمی‌افتد.
- **`dry_run: true`** روی هر عملیات نوشتن، دقیقاً همان درخواستی که ارسال می‌شد
  را بدون اجرا برمی‌گرداند.
- **سقف نرخ** به‌ازای هر توکن، پیش‌فرض ۶۰ فراخوان در دقیقه.
- **لاگ ممیزی** برای هر فراخوان، سمت سرور ذخیره و در استودیو قابل مشاهده.
- مسیرهای مخصوص مدیر (ساخت/ابطال توکن) توکن MCP را رد می‌کنند و به نشست واقعی
  استودیو نیاز دارند.

## نصب همراه CMS

- **سرور اختصاصی:** `./install.sh` به‌صورت پیش‌فرض `mcp/` را می‌سازد
  (`--no-mcp` رد می‌کند) و می‌تواند سرویس systemd اختیاری `rayomand-mcp` را نصب کند.
- **Docker:** سرویس `mcp` در `compose.yaml` پل HTTP را روی `127.0.0.1:8077`
  اجرا می‌کند. برای دادن توکن، `RAYOMAND_MCP_TOKEN` را تنظیم کنید.
- **دستی:** `cd mcp && npm install && npm run build` و سپس
  `node dist/index.js stdio`.

## توسعه

```bash
cd mcp
npm run dev          # اجرا از سورس با tsx
npm test             # تست‌های واحد و قراردادی
npm run build        # ساخت dist/
```

از ریشهٔ مخزن: `npm run mcp`، `npm run mcp:build`، `npm run test:mcp`.

## رفع اشکال

| پیام | علت | راه حل |
| --- | --- | --- |
| `RAYOMAND_TOKEN is required` | متغیر تنظیم نشده | توکن بسازید و اکسپورت کنید |
| `Refusing to send an MCP token over plain HTTP` | نشانی غیرمحلی با `http://` | از `https://` استفاده کنید یا `MCP_ALLOW_INSECURE=1` |
| `This token does not include the "…" scope` | دسترسی محدود | توکن با آن دسترسی بسازید |
| `This admin endpoint requires a Studio session` | استفاده از توکن روی `/api/mcp/tokens` | این مسیرها از طراحی فقط نشست‌اند |
| `RATE_LIMITED` | عبور از سقف | یک دقیقه صبر کنید یا `RAYOMAND_RATE_PER_MINUTE` را بالا ببرید |