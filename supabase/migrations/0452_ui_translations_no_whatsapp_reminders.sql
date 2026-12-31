-- Profile Settings: the daily reminders and time zone descriptions said that
-- reminders arrive on WhatsApp. They are sent in the app, so say that instead.
-- (English was already correct in i18n-en.ts.)
update public.ui_translations t
   set value = v.value, updated_at = now()
  from (values
    ('bn','dailyRemindersDesc','অ্যাপে প্রতিটি দৈনিক অনুস্মারক পেতে চান এমন সময় নির্ধারণ করুন'),
    ('hi','dailyRemindersDesc','ऐप में प्रत्येक दैनिक अनुस्मारक प्राप्त करने का समय निर्धारित करें'),
    ('id','dailyRemindersDesc','Atur waktu yang Anda inginkan untuk menerima setiap pengingat harian di aplikasi'),
    ('ja','dailyRemindersDesc','各リマインダーをアプリで受け取る時間を設定します'),
    ('ko','dailyRemindersDesc','매일 알림을 앱으로 받을 시간을 설정하세요'),
    ('ta','dailyRemindersDesc','ஒவ்வொரு தினசரி நினைவூட்டலையும் செயலியில் பெற விரும்பும் நேரத்தை அமைக்கவும்'),
    ('te','dailyRemindersDesc','ప్రతి రోజువారీ రిమైండర్‌ను యాప్‌లో స్వీకరించాలనుకునే సమయాన్ని సెట్ చేయండి'),
    ('th','dailyRemindersDesc','ตั้งเวลาที่คุณต้องการรับการเตือนประจำวันแต่ละรายการในแอป'),
    ('vi','dailyRemindersDesc','Đặt thời gian bạn muốn nhận từng nhắc nhở hằng ngày trong ứng dụng'),
    ('zh','dailyRemindersDesc','设置你希望在应用内接收每个每日提醒的时间'),
    ('bn','timezoneHelper','সঠিক স্থানীয় সময়ে অনুস্মারক পাঠাতে ব্যবহৃত হয়'),
    ('hi','timezoneHelper','सही स्थानीय समय पर अनुस्मारक भेजने के लिए उपयोग किया जाता है'),
    ('id','timezoneHelper','Digunakan untuk mengirim pengingat pada waktu lokal yang tepat'),
    ('ja','timezoneHelper','リマインダーを現地の適切な時間に送るために使用されます'),
    ('ko','timezoneHelper','현지 시간에 맞춰 알림을 보내는 데 사용됩니다'),
    ('ta','timezoneHelper','சரியான உள்ளூர் நேரத்தில் நினைவூட்டல்களை அனுப்பப் பயன்படுத்தப்படுகிறது'),
    ('te','timezoneHelper','సరైన స్థానిక సమయంలో రిమైండర్‌లు పంపడానికి ఉపయోగించబడుతుంది'),
    ('th','timezoneHelper','ใช้เพื่อส่งการเตือนในเวลาท้องถิ่นที่ถูกต้อง'),
    ('vi','timezoneHelper','Dùng để gửi nhắc nhở đúng giờ địa phương'),
    ('zh','timezoneHelper','用于在正确的当地时间发送提醒')
  ) as v(language_code, key, value)
 where t.namespace = 'profileSettings'
   and t.language_code = v.language_code
   and t.key = v.key;
