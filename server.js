const express = require('express');
const cors = require('cors');
const schedule = require('node-schedule');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const path = require('path');
const QRCode = require('qrcode');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const BARBERS = {
    'معتز': '201021128559@s.whatsapp.net',
    'بوجي': '201007406310@s.whatsapp.net'
};
const ADMIN_PASSWORD = '1234';

let sock;
let isWhatsAppReady = false;
let latestQR = '';

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('baileys_auth');
    sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }) });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            latestQR = qr;
            console.log('📱 باركود الواتساب جاهز الآن على رابط: /whatsapp-qr');
        }
        if (connection === 'close') {
            isWhatsAppReady = false;
            if (lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut) connectToWhatsApp();
        } else if (connection === 'open') {
            isWhatsAppReady = true;
            latestQR = '';
            console.log('✅ تم ربط واتساب صالون مستر بوجي بنجاح!');
        }
    });
}
connectToWhatsApp();

app.get('/whatsapp-qr', async (req, res) => {
    if (isWhatsAppReady) {
        return res.send('<h1 style="text-align:center; color:green; font-family:sans-serif; margin-top:60px;">✅ واتساب صالون مستر بوجي مربوط وشغال بنجاح!</h1>');
    }
    if (!latestQR) {
        return res.send('<h2 style="text-align:center; font-family:sans-serif; margin-top:60px;">⏳ جاري تجهيز الباركود... حدّث الصفحة بعد 3 ثواني</h2><script>setTimeout(()=>location.reload(), 3000)</script>');
    }
    const qrImage = await QRCode.toDataURL(latestQR, { width: 300, margin: 2 });
    res.send(`
        <div style="text-align:center; font-family:sans-serif; background:#111; color:#FFD700; min-height:100vh; padding-top:50px;">
            <h2>📲 امسح باركود الواتساب لربط صالون مستر بوجي</h2>
            <div style="background:#fff; padding:15px; display:inline-block; border-radius:16px; margin:20px 0;">
                <img src="${qrImage}" width="280" height="280" />
            </div>
            <p style="color:#ccc;">افتح واتساب > الأجهزة المرتبطة > ربط جهاز (تتحدث الصفحة تلقائياً كل 15 ثانية)</p>
            <script>setTimeout(()=>location.reload(), 15000)</script>
        </div>
    `);
});

let bookings = [];

app.post('/api/book', async (req, res) => {
    try {
        if (!isWhatsAppReady) return res.json({ success: false, message: 'يرجى ربط الواتساب أولاً من رابط /whatsapp-qr' });

        const { name, phone, service, barber } = req.body;
        const selectedBarber = BARBERS[barber] ? barber : 'بوجي';
        const barberWhatsApp = BARBERS[selectedBarber];

        let cleanPhone = phone.replace(/\D/g, '');
        if (cleanPhone.startsWith('0')) cleanPhone = '2' + cleanPhone;
        const clientWhatsApp = `${cleanPhone}@s.whatsapp.net`;

        const now = new Date();
        const barberQueue = bookings.filter(b => b.barber === selectedBarber && b.status === 'pending' && b.time > now);
        const bookingDate = barberQueue.length === 0
            ? new Date(now.getTime() + 5 * 60 * 1000)
            : new Date(barberQueue[barberQueue.length - 1].time.getTime() + 30 * 60 * 1000);

        const queueNumber = barberQueue.length + 1;
        const formattedTime = bookingDate.toLocaleTimeString('ar-EG', {
            timeZone: 'Africa/Cairo',
            hour: '2-digit',
            minute: '2-digit'
        });
        const bookingId = Date.now();
        const domainUrl = `${req.protocol}://${req.get('host')}`;

        bookings.push({ id: bookingId, name, phone: clientWhatsApp, service, barber: selectedBarber, time: bookingDate, status: 'pending' });

        await sock.sendMessage(barberWhatsApp, {
            text: `🔥✂️ *جالك زبون يا ريس عايزين نشتغل بقى!*\n\n👨‍🎨 الحلاق المختار: *${selectedBarber}*\n👤 اسم الزبون: *${name}*\n💈 الخدمة: ${service}\n🔢 دوره عندك: *#${queueNumber}*\n⏰ الموعد المتوقع: *${formattedTime}*\n📱 رقم الزبون: ${phone}\n\n✅ لتأكيد حضور الزبون:\n${domainUrl}/api/checkin/${bookingId}`
        });

        await sock.sendMessage(clientWhatsApp, {
            text: `أهلاً بك يا *${name}* في *صالون مستر بوجي* ✂️\nتم حجز دورك مع الكابتن *${selectedBarber}* بنجاح!\n🔢 رقم دورك: *#${queueNumber}*\n⏰ موعدك المتوقع: *${formattedTime}*\n\n✨ _لو عجبك تعاملنا اتكلم عننا، ولو في مشكلة اتواصل معانا.. بنحبكو في الله يا رجالة_ ❤️`
        });

        schedule.scheduleJob(bookingDate, async function() {
            const current = bookings.find(b => b.id === bookingId);
            if (!current || current.status !== 'pending') return;
            await sock.sendMessage(clientWhatsApp, { text: `مرحباً يا *${name}* 👋\nلقد حان موعدك الآن مع الكابتن *${selectedBarber}* في *صالون مستر بوجي* ✂️\n⚠️ يرجى الحضور خلال *10 دقائق* وإلا سيتم إلغاء الحجز تلقائياً.` });
            setTimeout(async () => {
                const check = bookings.find(b => b.id === bookingId);
                if (check && check.status === 'pending') {
                    check.status = 'cancelled';
                    await sock.sendMessage(clientWhatsApp, { text: `نعتذر يا *${name}* ❌ تم إلغاء حجزك تلقائياً لمرور 10 دقائق دون حضور.` });
                    await sock.sendMessage(barberWhatsApp, { text: `⚠️ يا كابتن ${selectedBarber}، تم إلغاء حجز (${name}) تلقائياً لعدم الحضور.` });
                }
            }, 10 * 60 * 1000);
        });

        res.json({ success: true, queueNumber, formattedTime, barber: selectedBarber });
    } catch (error) {
        res.status(500).json({ success: false, message: 'حدث خطأ أثناء الحجز.' });
    }
});

app.post('/api/admin/bookings', (req, res) => {
    if (req.body.password !== ADMIN_PASSWORD) return res.json({ success: false });
    res.json({ success: true, bookings });
});

app.post('/api/admin/update', async (req, res) => {
    if (req.body.password !== ADMIN_PASSWORD) return res.json({ success: false });
    const booking = bookings.find(b => b.id === req.body.id);
    if (booking) {
        booking.status = req.body.status;
        if (req.body.status === 'cancelled' && isWhatsAppReady) {
            await sock.sendMessage(booking.phone, { text: `نعتذر يا *${booking.name}* ❌ تم إلغاء حجزك مع الكابتن *${booking.barber}* من قبل إدارة صالون مستر بوجي.` });
        }
    }
    res.json({ success: true, bookings });
});

app.get('/api/checkin/:id', (req, res) => {
    const booking = bookings.find(b => b.id == req.params.id);
    if (booking) { booking.status = 'arrived'; res.send('<h1 style="text-align:center; color:green; font-family:sans-serif; margin-top:50px;">✅ تم تأكيد حضور العميل!</h1>'); }
    else { res.send('<h1 style="text-align:center; font-family:sans-serif; margin-top:50px;">❌ الحجز غير موجود</h1>'); }
});

app.get('/api/qr', async (req, res) => {
    const url = req.query.url || `${req.protocol}://${req.get('host')}`;
    const qr = await QRCode.toDataURL(url, { width: 220, margin: 2 });
    res.json({ qr });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🚀 صالون مستر بوجي يعمل الآن على: http://localhost:${PORT}`));
