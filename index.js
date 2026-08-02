const fs = require('fs');
const path = require('path');
const readline = require('readline');
const nodemailer = require('nodemailer');

// ─────────────────────────────────────────
//  Load .env manual (tanpa library tambahan)
// ─────────────────────────────────────────
function loadEnv(filepath = ".env") {
    if (!fs.existsSync(filepath)) {
        return;
    }
    let currentKey = null;
    let currentVals = [];
    const lines = fs.readFileSync(filepath, "utf-8").split(/\r?\n/);
    
    for (let line of lines) {
        const stripped = line.trimEnd();
        const bare = stripped.trim();
        if (!bare || bare.startsWith("#")) {
            continue;
        }
        if (bare.includes("=") && ![" ", "\t"].includes(stripped[0])) {
            if (currentKey) {
                process.env[currentKey] = currentVals.join("\n").trim();
                currentVals = [];
            }
            const parts = bare.split("=");
            currentKey = parts[0].trim();
            const val = parts.slice(1).join("=").trim();
            if (val) {
                currentVals = [val];
            }
        } else {
            currentVals.push(bare);
        }
    }
    if (currentKey) {
        process.env[currentKey] = currentVals.join("\n").trim();
    }
}

loadEnv();

// ─────────────────────────────────────────
//  Parse GMAIL_ACCOUNTS dari .env
//  Format tiap baris:  email|apppassword
// ─────────────────────────────────────────
function parseGmailAccounts() {
    const raw = process.env.GMAIL_ACCOUNTS || "";
    const accounts = [];
    const lines = raw.split(/\r?\n/);
    for (let line of lines) {
        line = line.trim();
        if (!line || !line.includes("|")) {
            continue;
        }
        const parts = line.split("|");
        const gmail = parts[0].trim();
        const pwd = parts.slice(1).join("|").trim();
        if (gmail.includes("@") && pwd) {
            accounts.push({ gmail: gmail, app_password: pwd });
        }
    }
    return accounts;
}

// ─────────────────────────────────────────
//  File untuk menyimpan state rotasi (last_index)
// ─────────────────────────────────────────
const ROTATION_STATE_FILE = "rotation_state.json";

function loadLastIndex() {
    /** Membaca last_index terakhir dari file, jika ada. */
    if (fs.existsSync(ROTATION_STATE_FILE)) {
        try {
            const data = JSON.parse(fs.readFileSync(ROTATION_STATE_FILE, "utf-8"));
            return typeof data.last_index === 'number' ? data.last_index : -1;
        } catch (e) {
            return -1;
        }
    }
    return -1;
}

function saveLastIndex(index) {
    /** Menyimpan last_index ke file. */
    fs.writeFileSync(ROTATION_STATE_FILE, JSON.stringify({ last_index: index }, null, 2));
}

// ─────────────────────────────────────────
//  Email template
// ─────────────────────────────────────────
const RECIPIENTS = ["android@support.whatsapp.com", "support@support.whatsapp.com"];
const SUBJECT = "Problem Login WhatsApp";

function buildBody(phone) {
    return (
        "السلام عليكم ورحمة الله وبركاته\n" +
        "اسمي [Violina] أود أن أستعرض المشاكل التي أواجهها\n" +
        "لقد حاولت التحقق من الرقم ولكن هناك نص \"Login not available now\" " +
        "عندما أكون مالك الرقم، يرجى مراجعته على الفور. هذا هو رقمي\n" +
        phone + "\n" +
        "السلام عليكم ورحمة الله وبركاته، شكرا لكم."
    );
}

// ─────────────────────────────────────────
//  Helper: normalise nomor (pastikan ada +)
// ─────────────────────────────────────────
function normalisePhone(raw) {
    raw = raw.trim();
    raw = raw.replace(/[^\d+]/g, "");
    if (!raw.startsWith("+")) {
        raw = "+" + raw;
    }
    return raw;
}

// ─────────────────────────────────────────
//  Kirim email via SMTP (Gmail)
// ─────────────────────────────────────────
async function sendEmailSmtp(account, phone) {
    const gmail = account.gmail;
    const appPass = account.app_password;
    const body = buildBody(phone);

    const transporter = nodemailer.createTransport({
        host: "smtp.gmail.com",
        port: 465,
        secure: true, // true untuk port 465
        auth: {
            user: gmail,
            pass: appPass
        },
        socketTimeout: 20000
    });

    const mailOptions = {
        from: gmail,
        to: RECIPIENTS.join(", "),
        subject: SUBJECT,
        text: body
    };

    try {
        await transporter.sendMail(mailOptions);
        console.log(`[${new Date().toISOString()}] | INFO | Email sent from ${gmail} for ${phone}`);
        return true;
    } catch (error) {
        if (error.code === 'EAUTH' || (error.response && error.response.includes('535'))) {
            console.error(`[${new Date().toISOString()}] | ERROR | SMTP Auth failed for ${gmail}`);
        } else {
            console.error(`[${new Date().toISOString()}] | ERROR | SMTP error: ${error.message}`);
        }
        return false;
    }
}

// ─────────────────────────────────────────
//  Fungsi utama interaktif dengan rotasi dan penyimpanan state
// ─────────────────────────────────────────
async function main() {
    const accounts = parseGmailAccounts();
    if (accounts.length === 0) {
        console.log("❌ ERROR: Tidak ada akun Gmail di file .env!");
        console.log("   Format contoh:\n   GMAIL_ACCOUNTS=\"email1|app_password1\\nemail2|app_password2\"");
        return;
    }

    console.log(`✅ ${accounts.length} akun Gmail terdaftar:`);
    accounts.forEach((acc, i) => {
        console.log(`   ${i + 1}. ${acc.gmail}`);
    });
    console.log("\n📧 Bot pengirim email ke WhatsApp Support.");
    console.log("   (Rotasi round-robin, state disimpan, waktu WIB)\n");

    // Load state rotasi terakhir
    let lastIndex = loadLastIndex();
    console.log(`[STATE] Indeks terakhir yang tersimpan: ${lastIndex}`);

    console.log("┌─────────────────────────────────────────────────┐");
    console.log("│  Ketik nomor telepon (dengan atau tanpa +)      │");
    console.log("│  atau ketik 'exit' / 'quit' untuk keluar.       │");
    console.log("└─────────────────────────────────────────────────┘");

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    const promptUser = () => {
        rl.question("\n📱 Nomor > ", async (rawInput) => {
            const trimmedInput = rawInput.trim();
            if (["exit", "quit", "keluar"].includes(trimmedInput.toLowerCase())) {
                console.log("👋 Keluar...");
                rl.close();
                return;
            }

            if (!trimmedInput) {
                console.log("❌ Nomor tidak boleh kosong.");
                promptUser();
                return;
            }

            const phone = normalisePhone(trimmedInput);
            if (phone.length < 9) { // '+' + minimal 8 digit
                console.log("❌ Nomor terlalu pendek (minimal 8 digit setelah +).");
                promptUser();
                return;
            }

            // Rotasi: pilih akun berikutnya secara berurutan
            lastIndex = (lastIndex + 1) % accounts.length;
            saveLastIndex(lastIndex); // simpan state setelah indeks berubah
            const account = accounts[lastIndex];

            // Debug print
            console.log(`[DEBUG] Menggunakan akun ke-${lastIndex + 1} dari ${accounts.length}: ${account.gmail}`);

            console.log(`📤 Mengirim email untuk ${phone} menggunakan ${account.gmail} ...`);
            const ok = await sendEmailSmtp(account, phone);

            if (ok) {
                // Waktu WIB (UTC+7)
                const nowWib = new Date(new Date().getTime() + (7 * 60 * 60 * 1000))
                    .toISOString()
                    .replace(/T/, ' ')
                    .replace(/\..+/, '') + " WIB";
                
                console.log(`✅ Email berhasil dikirim!`);
                console.log(`   Nomor : ${phone}`);
                console.log(`   Dari  : ${account.gmail}`);
                console.log(`   Waktu : ${nowWib}`);
            } else {
                console.log(`❌ Gagal kirim dari ${account.gmail}!`);
                console.log("   Periksa App Password di file .env");
            }

            promptUser();
        });
    };

    promptUser();
}

if (require.main === module) {
    main();
}