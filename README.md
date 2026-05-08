# MINDER V1.0

**MINDER**, OpenClaw üzerinde çalışan, Telegram üzerinden kullanılabilen deterministik bir hatırlatıcı ajanıdır.  
Projenin amacı basit ama güvenilir bir hatırlatma sistemi kurmaktır: kullanıcı doğal dille hatırlatma ister, MINDER bunu güvenli bir şekilde cron tabanlı zamanlamaya çevirir ve zamanı geldiğinde Telegram üzerinden mesaj gönderir.

Bu sürüm, özellikle düşük maliyetli ve stabil çalışacak şekilde tasarlandı. Basit hatırlatma işlemleri için LLM çıktısına bağımlı kalmaz; hatırlatma ekleme, listeleme, silme ve gönderim akışı yerel scriptler ve Linux cron üzerinden deterministik şekilde yürür.

---

## Projenin Amacı

MINDER, kişisel yapay zeka sistemimin hatırlatıcı bileşeni olarak geliştirildi. İlk denemelerde hatırlatmalar OpenClaw/LLM akışı üzerinden çalışıyordu; ancak bu yöntem hem API maliyeti oluşturuyor hem de model timeout, boş cevap veya `payloads=0` gibi hatalara açık kalıyordu.

V1.0 ile yapı sadeleştirildi:

- Hatırlatmalar cron ile zamanlanıyor.
- Gönderimler deterministic script üzerinden Telegram’a iletiliyor.
- Basit komutlar LLM cevabına bağımlı kalmadan router tarafından yakalanıyor.
- Geçmiş tek seferlik hatırlatmalar otomatik temizleniyor.
- Cevaplar daha okunabilir, kullanıcı dostu ve doğal hale getirildi.

---

## Temel Özellikler

### Doğal Dilden Hatırlatma Ekleme

MINDER, Telegram’dan gelen basit doğal dil isteklerini anlayıp hatırlatıcıya dönüştürebilir.

Örnekler:

```text
5 dakika sonra kahve molası ver diye hatırlat
2 saat sonra raporu kontrol et diye hatırlat
Yarın saat 09:00'da toplantıyı hatırlat
Her gün 08:00'de ilacımı hatırlat
```

Bu istekler router tarafından yakalanır ve uygun deterministic script çağrısına çevrilir.

---

### Okunabilir Hatırlatma Listesi

Kullanıcı aktif hatırlatmalarını Telegram’dan listeleyebilir:

```text
Hatırlatmalarımı listele
```

MINDER bu isteğe daha okunabilir bir formatta cevap verir:

```text
⏰ Aktif hatırlatıcıların:

1. Her gün 08:00
   Sabah hatırlatması
   ID: minder-...

2. 1 Haziran 2026 15:00
   Sınavlara 2 hafta kaldı!
   ID: minder-...
```

Bu liste doğrudan aktif cron kayıtlarından üretilir. Eski MEMORY.md veya manuel notlar aktif kaynak olarak kullanılmaz.

---

### Deterministik Telegram Gönderimi

Hatırlatma zamanı geldiğinde cron, `minder_send.sh` scriptini çalıştırır. Bu script OpenClaw’un Telegram mesaj gönderim komutunu kullanarak bildirimi iletir.

Bu sayede hatırlatma gönderimi:

- LLM cevabına bağlı değildir.
- Model timeout hatalarından etkilenmez.
- Gereksiz API maliyeti oluşturmaz.
- Daha öngörülebilir ve test edilebilir çalışır.

---

### Geçmiş Hatırlatmaları Temizleme

Tek seferlik hatırlatmalar zamanı geçtikten sonra cron içinde kalabilir. Bunun için `minder_prune.sh` scripti eklendi.

Bu script:

- Sadece geçmişte kalmış `once` hatırlatıcıları temizler.
- Günlük veya haftalık hatırlatıcılara dokunmaz.
- Gelecekteki tek seferlik hatırlatıcılara dokunmaz.
- Gerçek silme öncesinde crontab yedeği alır.

Ayrıca günlük otomatik temizlik için prune cron’u eklendi.

---

## Mimari

MINDER V1.0 dört ana parçadan oluşur:

```text
Telegram mesajı
      ↓
minder-router / before_dispatch
      ↓
deterministic reminder scripts
      ↓
Linux crontab
      ↓
minder_send.sh
      ↓
Telegram bildirimi
```

### Ana Bileşenler

| Bileşen | Görev |
|---|---|
| `minder-router` | Telegram’dan gelen basit hatırlatma isteklerini agent loop’a girmeden yakalar |
| `minder_add.sh` | Yeni hatırlatıcı ekler |
| `minder_list.sh` | Aktif hatırlatıcıları listeler |
| `minder_remove.sh` | ID ile hatırlatıcı siler |
| `minder_send.sh` | Telegram’a deterministik mesaj gönderir |
| `minder_prune.sh` | Geçmiş tek seferlik hatırlatıcıları temizler |
| Linux cron | Hatırlatmaların zamanında tetiklenmesini sağlar |

---

## Neden Router Kullanıldı?

İlk yapıda bazı işlemler başarılı olsa bile OpenClaw tarafında agent final cevabı boş kalabiliyordu. Bu durumda kullanıcıya şu tip bir hata dönüyordu:

```text
Agent couldn't generate a response
```

V1.0’da bu sorun `before_dispatch` tabanlı `minder-router` ile çözüldü. Router, basit hatırlatma işlemlerini model cevabına bırakmadan yakalar ve doğrudan kısa, okunabilir cevap üretir.

Bu yapı şu avantajları sağlar:

- Daha az API kullanımı
- Daha hızlı cevap
- Daha az hata
- Daha stabil hatırlatma akışı
- Daha kolay debug ve bakım

---

## Desteklenen Hatırlatma Türleri

### Tek Seferlik Hatırlatmalar

Belirli bir tarih ve saate kurulan hatırlatmalardır.

```text
1 Haziran 2026 saat 15:00'da sınavı hatırlat
```

### Göreli Zamanlı Hatırlatmalar

Dakika veya saat bazlı kısa vadeli hatırlatmalardır.

```text
5 dakika sonra su iç diye hatırlat
2 saat sonra kontrol et diye hatırlat
```

### Günlük Hatırlatmalar

Her gün aynı saatte çalışan hatırlatmalardır.

```text
Her gün 08:00'de ilacımı hatırlat
```

### Silme ve Listeleme

Her hatırlatıcının benzersiz bir ID’si bulunur. Bu ID ile hatırlatıcı kaldırılabilir.

```text
minder-... ID'li hatırlatmayı sil
```

---

## Güvenlik ve Dayanıklılık

MINDER, cron üzerinde çalıştığı için özellikle dikkatli tasarlandı.

Alınan önlemler:

- Hatırlatma gönderimi LLM’den bağımsızdır.
- Scriptler whitelist mantığıyla çalışır.
- Crontab doğrudan LLM tarafından düzenlenmez.
- Önemli değişikliklerde crontab yedeği alınır.
- API key ve credential dosyaları yedeklere açık şekilde dahil edilmez.
- Geçmiş hatırlatıcı temizliği sadece `once` türündeki geçmiş kayıtları hedefler.

---

## V1.0 Durumu

Bu sürümde doğrulanan akışlar:

- Telegram’dan hatırlatma listeleme
- Telegram’dan doğal dille hatırlatma ekleme
- Cron üzerinden zamanında Telegram bildirimi gönderme
- Geçmiş tek seferlik hatırlatıcıları temizleme
- `payloads=0` / boş cevap hatasının router ile giderilmesi
- Basit hatırlatma işlemlerinde LLM/API kullanımının büyük ölçüde devre dışı bırakılması

V1.0, MINDER’in temel ve güvenilir hatırlatıcı sürümüdür. Bundan sonraki geliştirmeler daha çok arayüz, gelişmiş doğal dil desteği, tekrar kuralları ve diğer kişisel ajanlarla entegrasyon üzerine yapılabilir.

---

## Not

MINDER, büyük ve karmaşık bir ürün olmaktan çok, kişisel yapay zeka sisteminin güvenilir bir altyapı bileşeni olarak tasarlandı. Bu yüzden öncelik “çok özellik” değil; stabilite, düşük maliyet, geri alınabilirlik ve gerçek kullanımda sorunsuz çalışmadır.
