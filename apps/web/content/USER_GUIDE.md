# คู่มือการใช้งาน SentinelCI

SentinelCI ดึงโค้ดจาก Git Repository มาสแกนหาช่องโหว่ตาม Pipeline `.gitlab-ci.yml` ใน Container ที่แยกจากระบบ แล้วแสดงผลในเว็บและส่งต่อไปยัง DefectDojo ได้

## สารบัญ

| อยากทำอะไร | อ่านหัวข้อ |
|---|---|
| สแกนครั้งแรกให้เร็วที่สุด | [สแกนครั้งแรกใน 5 ขั้นตอน](#สแกนครั้งแรกใน-5-ขั้นตอน) |
| เข้าสู่ระบบ เปลี่ยนรหัสผ่าน หรือลืมรหัสผ่าน | [1. บัญชีและการเข้าสู่ระบบ](#1-บัญชีและการเข้าสู่ระบบ) |
| เก็บ Token ของ Private Repo และเครื่องมือสแกน | [2. Credentials Vault](#2-credentials-vault) |
| เลือกหรือแก้ Pipeline ที่ใช้สแกน | [3. Template](#3-template) |
| สร้างโปรเจกต์ แชร์ให้ทีม หรือเลือก Secret | [4. โปรเจกต์](#4-โปรเจกต์) |
| สั่งสแกนเอง | [5. สั่งสแกน](#5-สั่งสแกน) |
| อ่านผล ดูว่าอะไรใหม่หรือแก้แล้ว ดาวน์โหลดรายงาน | [6. ผลสแกนและรายงาน](#6-ผลสแกนและรายงาน) |
| ให้ระบบสแกนเองตามเวลา | [7. ตั้งเวลาสแกน](#7-ตั้งเวลาสแกน) |
| รับแจ้งเตือนทาง Teams, Webhook หรืออีเมล | [8. การแจ้งเตือน](#8-การแจ้งเตือน) |
| ดูภาพรวมทุกโปรเจกต์ | [9. Dashboard](#9-dashboard) |
| ใช้ SonarQube | [10. SonarQube](#10-sonarqube) |
| ตรวจ Runtime หมดอายุและความพร้อมของ repo | [11. EOL และความพร้อมของโปรเจกต์](#11-eol-และความพร้อมของโปรเจกต์) |
| ตั้งค่าระบบและจัดการผู้ใช้ (Admin) | [12. งานของ Admin](#12-งานของ-admin) |
| ดูว่าใครทำอะไรได้ | [13. ตารางสิทธิ์](#13-ตารางสิทธิ์) |
| แก้ปัญหา | [14. ปัญหาที่พบบ่อย](#14-ปัญหาที่พบบ่อย) |

## สแกนครั้งแรกใน 5 ขั้นตอน

1. เข้าสู่ระบบที่เมนู **Settings** ด้วยอีเมลและรหัสผ่านที่ Admin ให้ แล้วเปลี่ยนรหัสผ่าน
2. ถ้าเป็น Private Repo ให้กด **+ Add Credential** ในหน้าเดียวกัน แล้วเพิ่ม **Git PAT** ถ้าเป็น Public Repo ข้ามขั้นนี้ได้
3. กด **New Scan** วาง URL ของ repo แล้วเลือก Branch และ Credential
4. เลือก Template (ระบบใหม่มี `default-security-pipeline.yml` ให้แล้ว) กด **Validate & Preview** แล้วกด **Start Scan**
5. รอจนสถานะเป็น `completed` แล้วเปิดแท็บ **Read-only Report Summary**

ระบบสร้างโปรเจกต์จาก URL นี้ให้อัตโนมัติ จากนั้นเปิดหน้าโปรเจกต์เพื่อ[เพิ่มสมาชิก](#สมาชิกของโปรเจกต์) [ตั้งเวลาสแกน](#7-ตั้งเวลาสแกน) และ[ตั้งการแจ้งเตือน](#8-การแจ้งเตือน)ได้

### คำที่ใช้ในระบบ

| คำ | ความหมาย |
|---|---|
| **โปรเจกต์** | Git Repository หนึ่งรายการ พร้อมค่าเริ่มต้น สมาชิก และประวัติสแกน |
| **Template** | ไฟล์ `.gitlab-ci.yml` กลางที่กำหนดว่าจะใช้เครื่องมืออะไรสแกน |
| **Credential** | Token หรือ Key ที่เก็บแบบเข้ารหัส ใช้ดึงโค้ดหรือเชื่อมต่อเครื่องมือ |
| **Scanner Secret** | Credential ที่ส่งเป็นตัวแปรเข้าสแกน เช่น `SONAR_TOKEN` |
| **Finding** | ช่องโหว่หรือปัญหาหนึ่งรายการที่เครื่องมือพบ |
| **Artifact** | ไฟล์รายงานที่สแกนสร้างขึ้น |

---

## 1. บัญชีและการเข้าสู่ระบบ

เปิดเมนู **Settings** (`/settings`) แล้วเข้าสู่ระบบด้วยอีเมลและรหัสผ่านที่ Admin สร้างให้ ระบบมีบัญชีสองแบบ

- **Admin** ดูแลทั้งระบบ คือผู้ใช้ นโยบายความปลอดภัย Template และทุกโปรเจกต์ บัญชีแรกของระบบเป็น Admin
- **Member** ใช้ Credential ของตัวเอง และเห็นเฉพาะโปรเจกต์ที่เป็นสมาชิก

การสมัครเองปิดอยู่หลังมีบัญชีแรก เว้นแต่ผู้ดูแลเซิร์ฟเวอร์เปิดไว้

### เปลี่ยนรหัสผ่าน

กด **เปลี่ยนรหัสผ่าน** ข้างอีเมลของคุณ ควรทำทันทีหลังได้รหัสผ่านจาก Admin เครื่องอื่นที่เข้าสู่ระบบค้างไว้จะหลุดทันที

### ลืมรหัสผ่าน

แจ้ง Admin ให้ตั้งรหัสผ่านใหม่ให้ โปรเจกต์ สมาชิกภาพ และ Credential ของคุณไม่เปลี่ยน เมื่อเข้าได้แล้วให้เปลี่ยนรหัสผ่านเองอีกครั้ง เพราะ Admin รู้รหัสที่ตั้งให้

### ถูกพักการเข้าสู่ระบบหรือหลุดเอง

- ใส่รหัสผ่านผิดครบ 10 ครั้งใน 15 นาที ต้องรอตามเวลาที่หน้าเว็บแจ้ง ระหว่างนั้นใส่รหัสถูกก็ยังเข้าไม่ได้ ถ้า Admin ตั้งรหัสใหม่ให้ บัญชีจะพ้นการพักทันที
- การเข้าสู่ระบบอยู่ได้ 7 วัน เมื่อครบแล้วระบบพาไปเข้าสู่ระบบใหม่และกลับมาหน้าเดิม ข้อมูลในฟอร์มที่ยังไม่บันทึกจะหาย

---

## 2. Credentials Vault

อยู่ในหน้า `/settings` หากต้องการสแกน **Private Repository** หรือใช้ Token ของเครื่องมือสแกน (เช่น `SONAR_TOKEN`, DefectDojo API Token):
1. ไปที่เมนู **Settings** → ส่วน **Credentials Vault** แล้วกดปุ่ม **+ Add Credential**
2. เลือกประเภท Credential โดยฟอร์มจะปรับช่องกรอกให้ตรงกับแต่ละประเภทโดยอัตโนมัติ:
   - **Git PAT (`git_pat`):** ระบุ `Username` (ไม่บังคับ ค่าเริ่มต้น `oauth2`) และ `Personal Access Token` (มีปุ่มแสดง/ซ่อน)
   - **Git SSH (`git_ssh`):** วาง SSH Private Key แบบหลายบรรทัด หรือกด **อัปโหลดไฟล์ Key** (`.pem`, `id_ed25519` ฯลฯ) พร้อมระบุ `Passphrase` หากมี ระบบจะตรวจรูปแบบ PEM ให้อัตโนมัติ
   - **Scanner Secret (`scanner_secret`):** เลือกกรอกแบบ **Preset** (DefectDojo API Token, SonarQube Token) หรือ **ตาราง Key–Value** เพื่อฉีดเป็น Environment Variables เข้า Job Container **เฉพาะสแกนของโปรเจกต์ที่เลือกใช้ Secret นั้น** (ดู [การเลือก Secret ของโปรเจกต์](#การเลือก-secret-ของโปรเจกต์)) ส่วน Token ที่ผูกกับ DefectDojo Integration ระบบใช้ส่งผลเอง จะไม่ถูกส่งเข้า Job
3. สามารถเพิ่ม **หมายเหตุ (Description)** และ **วันหมดอายุ (Expires At)** เพื่อให้ระบบแสดงแถบเตือนเมื่อใกล้หมดอายุหรือหมดอายุแล้ว
4. กด **ทดสอบ (Test)** พร้อมระบุ Repository URL หรือ API URL (ไม่บังคับ) เพื่อตรวจสอบรูปแบบหรือการเชื่อมต่อก่อนบันทึก (ระบบจะปฏิเสธ URL ที่ชี้ไปยัง `localhost`/loopback, Cloud Metadata `169.254.169.254`, IPv4-mapped IPv6, service ภายในระบบ เช่น `docker-proxy`/`postgres`/`redis` และไม่อนุญาตให้ทำ HTTP Redirect เพื่อป้องกัน SSRF)
   - **DefectDojo:** เมื่อระบุ API URL ระบบจะลองใช้ Token จริง ใช้ได้กับบัญชีที่ไม่ใช่ผู้ดูแล DefectDojo และแจ้งแยกกันว่า Token ไม่ถูกต้อง หรือ Token ถูกแต่บัญชีไม่มีสิทธิ์
   - **SonarQube และ Secret อื่น:** ตรวจเฉพาะรูปแบบ ยังไม่ได้ลองเชื่อมต่อจริง
5. **สิทธิ์การเข้าถึง Credential:** ผู้ใช้ `Member` จะเห็น แก้ไข ทดสอบ ลบ และนำไปผูกกับโปรเจกต์/สแกน/Git Import ได้เฉพาะ Credential ที่ตนเองสร้างขึ้นเท่านั้น ส่วน `Admin` สามารถจัดการได้ทั้งหมด Credential ที่ไม่มีเจ้าของ (ผู้สร้างถูกลบบัญชี) จะไม่ถูกส่งเข้าสแกนใด จนกว่า `Admin` จะกดปุ่ม **รับเป็นเจ้าของ** บนการ์ดที่มีป้าย **ไม่มีเจ้าของ**
6. **การแก้ไข / หมุนเวียน (Rotate) Secret:** กดปุ่ม **แก้ไข / Rotate** บนการ์ดเพื่อแก้ชื่อ/หมายเหตุ/วันหมดอายุ หรือติ๊ก **หมุนเวียนค่า Secret ใหม่** โดยไม่ทำให้การผูกใช้งานใน Template Source และ DefectDojo หลุด
7. **การลบ:** ระบบจะแสดงจำนวนและรายชื่อจุดที่กำลังใช้งาน Credential นั้นอยู่ และให้ยืนยันก่อนลบเสมอ หาก Credential นั้นผูกอยู่กับ DefectDojo Integration ระบบจะปลดการผูกออกจากฐานข้อมูลให้อัตโนมัติ
8. **การแชร์ Scanner Secret (สำหรับ Admin):** กดปุ่ม **แชร์** บน Scanner Secret ที่ตนเองเป็นเจ้าของ แล้วเลือกสมาชิกเป็นรายคน
   - สมาชิกที่ได้รับแชร์เลือกใช้ Secret นั้นในโปรเจกต์ของตนเองได้ และเห็นเฉพาะชื่อ แก้ไขหรือลบไม่ได้ คนที่ไม่ได้รับแชร์จะไม่เห็น
   - **คนที่ได้รับแชร์อ่านค่าจริงได้ผ่านคำสั่งในสแกน** จึงควรแชร์เฉพาะคนที่ไว้ใจ และใช้ Token ที่มีสิทธิ์เท่าที่จำเป็น
   - เมื่อเลิกแชร์ Secret จะถูกถอดออกจากโปรเจกต์ของคนนั้นทันที หากเคยอ่านค่าไปแล้วควร Rotate Token ด้วย

---

## 3. Template

จัดการไฟล์ `.gitlab-ci.yml` กลางที่หน้า `/templates`

> **สิทธิ์การใช้งาน:** การเพิ่ม/แก้ไข/ลบ/Sync **Template Sources** และสร้าง/แก้ไข/ลบ **Template** ส่วนกลางจำกัดเฉพาะผู้ใช้สิทธิ์ **Admin** เท่านั้น ส่วนผู้ใช้ **Member** สามารถเปิดดูรายการ Template, ตรวจสอบ YAML (`Validate`) และนำไปใช้สั่งสแกนได้ตามปกติ (หากต้องการปรับเฉพาะรอบสแกน ให้ใช้ช่อง **YAML Override** ที่หน้า `/scans/new`)

### 3.1 ดึงและจัดการ Template จาก Git Repository (แนะนำสำหรับ Repo ที่แยก Folder ไว้แล้ว)
1. ไปที่เมนู **Templates** แล้วกดปุ่ม **Git Sources** มุมขวาบนเพื่อเปิดแผงจัดการ Source (พับเก็บได้เพื่อให้พื้นที่ Editor กว้างขึ้น)
2. กรอกชื่อ Source, Git URL ของ Template Repo, Branch และเลือก Credential (ถ้าเป็น Private Repo) แล้วกด **Register Source**
3. กดปุ่ม **Sync Now** เพื่อให้ระบบดึงไฟล์ `*.yml` / `*.yaml` ทั้งหมดและจัดหมวดหมู่ตามโครงสร้าง Folder ให้ทางด้านซ้ายอัตโนมัติ
4. สามารถกด **Edit** เพื่อแก้ไขชื่อ/Branch/Credential ของ Source เดิม หรือกด **Delete** เพื่อลบ Source (ในหน้าต่างยืนยันสามารถติ๊กเลือกว่าจะลบ Template ที่ซิงก์มาจาก Source นั้นทิ้งด้วย หรือเก็บไว้เป็น Custom Template)

### 3.2 ค้นหา ดู แก้ไข คัดลอก และลบ Template
- **ค้นหาและกรอง:** ใช้ช่องค้นหาด้านซ้ายเพื่อค้นหาตามชื่อไฟล์หรือ Folder และใช้ปุ่มกรอง `All` / `Custom` / `Git`
- **แก้ไขและตรวจสอบแบบเรียลไทม์:** คลิกเลือกไฟล์ Template เพื่อเปิดดูหรือแก้ไขใน **Monaco Editor** พร้อมแถบ **Pipeline Summary** สรุปรายชื่อ `Stages` และ `Jobs` (ชื่อ job + image) และตรวจสอบ Syntax / Security Policy ทันที:
   - **รองรับ:** `stages`, `variables`, `default`, `image`, `before_script`, `script`, `after_script`, `artifacts.paths`, `allow_failure`, `needs`, `timeout`, `include: local`, `extends` และ YAML Anchors
   - หากใช้ Docker Image ที่ไม่อยู่ใน Allowlist (โดย wildcard `*` จะจับคู่เฉพาะภายใน segment ไม่ข้ามเครื่องหมาย `/` เช่น `alpine:*` จับคู่เฉพาะ tag ของ `alpine` เท่านั้น), ใช้คำสั่ง/ตัวแปร/entrypoint ที่เกี่ยวข้องกับสิทธิ์ privileged หรือ `docker:dind` (ทั้งระดับ Global `variables` และระดับ Job), หรือใช้ Symlink ที่ชี้ออกนอก Repository ใน `.gitlab-ci.yml` / `include: local` ระบบจะปฏิเสธทันที
  - หากมีการแก้ไขที่ยังไม่ได้บันทึก ระบบจะแสดงป้าย `Unsaved changes` และถามยืนยันก่อนสลับไปไฟล์อื่น
- **Fork / Duplicate และแจ้งเตือนไฟล์จาก Git:** หากเปิด Template ที่ซิงก์มาจาก Git ระบบจะแสดงแถบเตือนว่าการแก้ไขตรงนี้จะถูกเขียนทับเมื่อกด Sync รอบถัดไป สามารถกด **Fork as Custom** (หรือ **Duplicate** สำหรับ Custom Template) เพื่อคัดลอกมาเป็น Custom Template ใหม่ได้ทันที
- **ลบ Template:** กดปุ่ม **Delete** บนแถบหัว Editor หรือปุ่ม `×` ข้างชื่อไฟล์ในรายการด้านซ้ายแล้วกดยืนยัน (ประวัติการสแกนเดิมที่เคยใช้ Template นี้จะยังคงอยู่)
- **นำไปสแกนทันที:** กดปุ่ม **Use in New Scan** เพื่อเปิดหน้า `/scans/new` โดยเลือก Template นี้ให้โดยอัตโนมัติ

---

## 4. โปรเจกต์

หน้า `/projects` จัดกลุ่มประวัติการสแกนตาม Git Repository URL และเก็บค่าเริ่มต้นประจำโปรเจกต์ไว้ล่วงหน้า:
1. ไปที่เมนู **Projects** ด้านซ้าย เพื่อดูรายการโปรเจกต์ทั้งหมด (โปรเจกต์จะถูกสร้างอัตโนมัติเมื่อสั่งสแกน Repo ใหม่ หรือสร้าง/นำเข้าเองจากหน้านี้)
2. กดปุ่ม **+ สร้างโปรเจกต์** เพื่อเพิ่ม Repository ใหม่ พร้อมกำหนดค่าเริ่มต้น:
   - **Git Repository URL:** ระบบจะ normalize URL อัตโนมัติ (เช่นตัด `.git` ท้าย URL) เพื่อป้องกันโปรเจกต์ซ้ำ
   - **Default Branch, Default Template และ Default Credential:** ใช้เป็นค่าเริ่มต้นเมื่อกดสแกนจากโปรเจกต์นี้ (ช่อง Default Branch ดึงรายการ Branch จาก Repo มาให้เลือกเช่นเดียวกับหน้า New Scan) (หาก Credential ที่ผูกไว้ถูกลบ ระบบจะตั้งค่าเป็นว่างให้เลือกใหม่ได้โดยไม่ทำให้โปรเจกต์พัง)
   - **Ignore paths เริ่มต้น (ไม่บังคับ):** รายการ path ที่ข้ามตอน clone ของทุกสแกนในโปรเจกต์นี้ (ดูรายละเอียดและข้อจำกัดในหัวข้อ 5)
   - **การสร้างโปรเจกต์อัตโนมัติ:** ไม่ต้องสร้างโปรเจกต์ก่อนก็ได้ ที่หน้า **New Scan** หากวาง URL ใหม่ระบบจะสร้างโปรเจกต์จาก URL นั้นให้ตอนกด **Start Scan** (ใช้ Branch และ Credential ของการสแกนนั้นเป็นค่าเริ่มต้น ไม่ผูก Template เพื่อไม่ให้ YAML Override ชั่วคราวกลายเป็นค่าเริ่มต้น) และถ้า URL ตรงกับโปรเจกต์ที่มีอยู่แล้ว ระบบจะผูกเข้ากับโปรเจกต์เดิมให้
3. บนการ์ดของแต่ละโปรเจกต์ สามารถคลิกที่ **Git Repository URL** (พร้อมไอคอนเปิดแท็บใหม่) เพื่อเปิดไปยัง Repo ต้นทางในแท็บใหม่ได้ทันที (รองรับทั้ง HTTPS และ SSH URL), กด **สแกนทันที** (ระบบจะกรอก Repo, Branch, Template และ Credential ให้อัตโนมัติที่หน้า New Scan โดยยังปรับแต่ง YAML Override รายครั้งได้ตามเดิม) หรือกด **ดูประวัติ** เพื่อเปิดหน้า `/projects/[id]` ดูเฉพาะประวัติการสแกนและปุ่ม **เปิด Repo** ของโปรเจกต์นั้น
4. กด **แก้ไข** หรือ **ลบ** โปรเจกต์ได้ตามสิทธิ์ของคุณ (ดู [สมาชิกของโปรเจกต์](#สมาชิกของโปรเจกต์)) การลบโปรเจกต์จะทำให้หายจากรายการของสมาชิกทุกคน ประวัติสแกนไม่ถูกลบ แต่แต่ละคนจะเหลือเฉพาะสแกนที่ตัวเองสั่ง

### 4.1 จัดหมวดหมู่ด้วย Project Groups
- Group เป็นของส่วนตัว สมาชิกคนอื่นในโปรเจกต์เดียวกันไม่เห็น และจัดโปรเจกต์ที่ได้รับแชร์เข้า Group ของตัวเองได้ (ผู้ชมใช้ปุ่ม **จัดกลุ่ม**)
- กดปุ่ม **จัดการ Group** เพื่อสร้าง, แก้ไข (ชื่อ, คำอธิบาย, สีป้าย Badge) หรือลบ Group (การลบ Group จะไม่ลบโปรเจกต์ข้างใน เพียงแต่ย้ายเป็น `Ungrouped`)
- ใช้แถบ **Filter Pills** ด้านบนของหน้า `/projects` เพื่อกรองดูโปรเจกต์ตาม Group หรือดูเฉพาะ `Ungrouped` และสามารถย้ายโปรเจกต์เข้า-ออก Group ได้ผ่านปุ่ม **แก้ไข** บนการ์ดโปรเจกต์

### 4.2 นำเข้าหลายโปรเจกต์พร้อมกันจาก Git Provider (`Import from Git`)
1. สร้าง Credential ประเภท **Git PAT (`git_pat`)** ใน**Credentials Vault** ในหน้า `/settings` ที่มีสิทธิ์อ่านรายการ Repository (`repo` สำหรับ GitHub หรือ `read_api` + `read_repository` สำหรับ GitLab)
2. กดปุ่ม **Import from Git** ที่หน้า `/projects`
3. เลือก **Git Provider** (`GitHub` หรือ `GitLab / Self-Hosted GitLab`), ระบุ **Base URL** (กรณีเป็น Self-Hosted เช่น `https://gitlab.company.com`) และเลือก `git_pat` จาก Vault จากนั้นกด **ดึงรายการ Repo** (ระบบจะดึงรายการทั้งหมดของ PAT ให้ในรอบเดียว สูงสุด 2,000 รายการ; หากบัญชีมีมากกว่า 2,000 รายการสามารถระบุ **คำค้นฝั่ง Git** เพื่อเจาะจงเพิ่มเติมได้)
4. ใช้ช่อง **กรองรายการ Repo ทันที** เหนือรายการเพื่อพิมพ์ค้นหาตามชื่อโปรเจกต์, Org/Namespace หรือคำอธิบาย แล้วติ๊กเลือก Repository ที่ต้องการนำเข้า (ปุ่มเลือกทั้งหมดจะเลือกเฉพาะรายการที่แสดงอยู่หลังกรอง และรายการที่มีอยู่แล้วจะติดป้าย `Imported`) จากนั้นเลือกรูปแบบการจัดลง Group:
   - **Auto-group ตาม Git Org / Namespace อัตโนมัติ** (สร้าง/จับคู่ Group ตาม Org หรือ Subgroup ของ Git ให้เลย)
   - **ใส่ลง Group ที่มีอยู่แล้ว** หรือ **สร้าง Group ใหม่** หรือ **ไม่จัดกลุ่ม (Ungrouped)**
5. กด **นำเข้า** ระบบจะสร้างโปรเจกต์พร้อมผูก `Default Branch` และ `Default Credential` (PAT ที่ใช้ดึง) ให้อัตโนมัติ

### สมาชิกของโปรเจกต์

การ์ด **สมาชิก** ในหน้า `/projects/[id]` ใช้แชร์โปรเจกต์และผลสแกนให้คนอื่น เจ้าของกรอกอีเมลของผู้ใช้ที่มีบัญชีอยู่แล้ว เลือกบทบาท แล้วกด **เพิ่ม**

| บทบาท | ทำอะไรได้ |
|---|---|
| **ผู้ชม** | ดูผลสแกนและ Log ดาวน์โหลดรายงาน และจัดโปรเจกต์เข้า Group ของตัวเอง |
| **ผู้แก้ไข** | เพิ่มจากผู้ชม: สั่งและยกเลิกสแกน ตั้งเวลาสแกน ส่งผลเข้า DefectDojo ซ้ำ แก้การตั้งค่า และเลือก Secret ของตัวเอง |
| **เจ้าของ** | เพิ่มจากผู้แก้ไข: จัดการสมาชิกและการแจ้งเตือน เปลี่ยน Git Repository URL และลบโปรเจกต์ |

- **เพิ่มเป็นผู้แก้ไขเฉพาะคนที่ไว้ใจ** เพราะผู้แก้ไขเปลี่ยนการตั้งค่าที่สแกนของสมาชิกคนอื่นใช้ร่วมกันได้
- มีเจ้าของได้หลายคน และต้องเหลืออย่างน้อยหนึ่งคนเสมอ `Admin` ทำได้เท่าเจ้าของในทุกโปรเจกต์
- กด **ออก** เพื่อออกจากโปรเจกต์เอง คนที่ออกหรือถูกนำออกจะไม่เห็นผลสแกนของโปรเจกต์นั้นอีก รวมถึงสแกนที่ตัวเองเคยสั่ง
- **การแชร์โปรเจกต์ไม่ได้แชร์ Credential:** สแกนใช้ได้เฉพาะ Git Credential และ Secret ที่คนสั่งสแกนมีสิทธิ์ ถ้าเป็น Private Repo ผู้แก้ไขต้องมี Git Credential ของตัวเอง ถ้าใช้ SonarQube ต้องมี `SONAR_TOKEN` ของตัวเองหรือให้ Admin แชร์ให้
- ถ้าเจ้าของเปลี่ยน Git Repository URL ระบบจะปลด Default Credential และ Secret ที่คนเปลี่ยนไม่มีสิทธิ์ใช้ออกจากโปรเจกต์
- สิทธิ์นี้มีผลเฉพาะใน SentinelCI การเปิดดูใน DefectDojo หรือ SonarQube ต้องให้สิทธิ์ที่ระบบนั้นแยก

### การเลือก Secret ของโปรเจกต์

การ์ด **Secret ที่ใช้ตอนสแกน** ในหน้า `/projects/[id]` กำหนดว่าสแกนของโปรเจกต์นี้จะได้รับ Scanner Secret ตัวใด ติ๊กตัวที่ต้องการแล้วกด **บันทึก**
- ในโปรเจกต์ที่มีหลายสมาชิก แต่ละคนเห็นและเลือกได้เฉพาะ Secret ที่ตัวเองมีสิทธิ์ และแต่ละสแกนได้รับเฉพาะตัวที่คนสั่งสแกนมีสิทธิ์
- ตัวที่ไม่ได้เลือกจะไม่ถูกส่งเข้าสแกน **โปรเจกต์ใหม่จะยังไม่มี Secret** ต้องเลือกก่อนสแกนด้วยเครื่องมือที่ใช้ Token เช่น SonarQube
- รายการมี Secret ของคุณเอง และตัวที่ Admin แชร์ให้ (มีป้าย **แชร์จาก Admin**) พร้อมชื่อตัวแปร แต่ไม่แสดงค่า
- เลือก Secret สองตัวที่ใช้ชื่อตัวแปรเดียวกันพร้อมกันไม่ได้ ถ้าชื่อซ้ำกันภายหลังเพราะแก้ไข Secret ระบบจะใช้ตัวที่สร้างล่าสุดและแจ้งเตือนที่ต้น Log ของแต่ละ Job
- หน้า `/scans/new` แสดงชื่อ Secret ที่จะใช้เมื่อเลือกโปรเจกต์ และต้น Log ของแต่ละ Job บอกชื่อ Secret ที่ได้รับจริง

---

## 5. สั่งสแกน

สั่งสแกนที่หน้า `/scans/new` ถ้าต้องการให้ระบบสแกนเอง ดู [ตั้งเวลาสแกน](#7-ตั้งเวลาสแกน)

1. กดปุ่ม **+ New Scan** หรือเลือกเมนู **New Scan**
2. กรอกข้อมูลเป้าหมาย:
   - **โปรเจกต์ (ไม่บังคับ):** เลือกโปรเจกต์ที่มีอยู่เพื่อกรอก Repo, Branch, Credential และ Template ตามค่าเริ่มต้นของโปรเจกต์ให้อัตโนมัติ (แก้ไขค่าเหล่านั้นต่อได้ก่อนกดสแกน)
   - **Git Repository URL:** วาง URL ของโปรเจกต์ที่ต้องการสแกน (รองรับ `https://` และ `ssh://` จาก GitHub, GitLab, Bitbucket หรือ Git ภายในองค์กร — **ห้ามฝัง `username:password@` หรือ Token ใน URL** เช่น `https://user:token@github.com/...` ให้บันทึกผ่าน Credentials Vault แทน; สำหรับ `ssh://` ระบุได้เฉพาะ username เช่น `ssh://git@host/org/repo.git` โดยห้ามใส่รหัสผ่านใน URL)
   - **Branch:** เมื่อกรอก Git Repository URL แล้ว ระบบจะดึงรายการ Branch ทั้งหมดจาก Repo มาให้เลือกในรายการแบบ Dropdown ที่ **พิมพ์ค้นหาชื่อ Branch ได้ทันที** (รองรับ repo ที่มีหลายสิบหรือหลายร้อย branch และใช้คีย์บอร์ดเลื่อนเลือกได้; ถ้า Repo เป็น Private ให้เลือก Credential ก่อน) หากดึงรายการไม่ได้ ช่องจะกลายเป็นช่องพิมพ์ชื่อ Branch เอง (เช่น `main`, `develop`)
   - **Git Credential:** เลือก Credential ที่บันทึกไว้ (เว้นว่างได้สำหรับ Public Repo)
   - **Ignore paths (ไม่บังคับ):** รายการไฟล์/โฟลเดอร์ที่ **ไม่ต้องดึงลง workspace และไม่ถูกสแกน** (หนึ่งบรรทัดต่อหนึ่ง path) เช่น `IPS/Layouts/UserManual/` หรือ `*.min.js` ใช้เมื่อ Clone ล้มด้วยข้อความ `Filename too long` (Linux จำกัดชื่อไฟล์ไม่เกิน 255 ไบต์ ภาษาไทยนับ 3 ไบต์ต่ออักษร) หรืออยากข้ามไฟล์ที่ไม่ใช่โค้ดของทีม
     - path ที่มี `/` นับจาก root ของ Repo (เช่น `docs/legacy`) ส่วนชื่อที่ไม่มี `/` (เช่น `*.min.js`, `vendor/`) จะตรงกับทุกระดับของโฟลเดอร์
     - ห้ามใช้ `..`, `.`, `//`, `\`, ขึ้นต้นด้วย `#` หรือ `!` (รวมถึงหลังตัด `./` หรือ `/`), ห้ามชี้ `.git` ในทุกระดับ และห้ามใช้ pattern wildcard ล้วนที่ครอบคลุมทั้ง Repo (เช่น `*`, `**/*`, `?*`, `[*]`) ใส่ได้ไม่เกิน 50 รายการ รายการละไม่เกิน 300 ตัวอักษร
     - ถ้าเลือกโปรเจกต์ที่ตั้ง **Ignore paths เริ่มต้น** ไว้ ระบบจะกรอกให้ในช่องนี้ (แก้หรือลบได้เฉพาะสแกนครั้งนี้) และหากปล่อยช่องนี้ว่างไว้โดยไม่ได้แก้ไข ระบบจะสืบทอดค่า Ignore paths เริ่มต้นของโปรเจกต์ให้อัตโนมัติ พร้อมแสดงรายการที่ข้ามไว้ใน Live Log ของขั้น clone
     - **ข้อจำกัด:** ไฟล์ที่ข้ามไปไม่ถูกตรวจโดย Semgrep, Trivy และ SonarQube ส่วน Gitleaks อ่านจากประวัติ Git (`.git`) จึงอาจยังตรวจเนื้อหา path ที่ข้ามอยู่
3. เลือก **Template `.gitlab-ci.yml`** ที่ต้องการใช้สแกน
   - *(ทางเลือก)* หากต้องการปรับแก้ Pipeline เฉพาะการสแกนครั้งนี้ สามารถแก้ไขในช่อง **YAML Override** ได้โดยไม่กระทบไฟล์ Template ต้นฉบับ ใช้ได้ทั้ง Admin และ Member โดย YAML จะเก็บไว้กับสแกนครั้งนั้น เห็นเฉพาะเจ้าของสแกนและ Admin และกด **สแกนอีกครั้ง** เพื่อใช้ซ้ำได้ (ยังต้องผ่าน Security Policy เหมือน Pipeline ปกติ และห้ามใส่ Token ลงใน YAML ให้ใช้ Scanner Secret แทน)
4. กด **Validate & Preview** เพื่อตรวจสอบความถูกต้องก่อนรัน จากนั้นกด **Start Scan**
5. **สแกนซ้ำ:** ที่หน้ารายละเอียดการสแกนที่จบแล้ว (completed / failed / cancelled) กดปุ่ม **สแกนอีกครั้ง** ระบบจะกรอก Repo, Branch, Credential และ Template จากการสแกนเดิมให้ ตรวจสอบแล้วกด **Start Scan** ได้เลย

---

## 6. ผลสแกนและรายงาน

เมื่อกดเริ่มสแกน ระบบจะพาไปหน้า `/scans/[id]` ซึ่งมีแท็บ Log, รายงาน และ Artifacts

### 6.1 Pipeline Stages & Live Logs
- แสดง **Pipeline Stages & Jobs** จัดกลุ่มแยกตาม Stage และเรียงลำดับคงที่ตาม `stages:` ใน `.gitlab-ci.yml` พร้อมเส้นเชื่อมระหว่าง Stage (แนวนอนบนหน้าจอกว้างและแนวตั้งบนมือถือ) และป้ายสรุปสถานะของแต่ละ Stage โดยตำแหน่งการ์ดจะไม่สลับไปมาระหว่างรัน
- แสดงสถานะรวมของการสแกนแบบ Real-time (`QUEUED` → `CLONING` → `VALIDATING` → `RUNNING` → `PARSING` → `DONE`)
- ดู Console Log ของแต่ละ Job ได้ทันทีแบบ Real-time (ค่า Secret ทุกตัวจะถูกปิดบังเป็น `[MASKED]` อัตโนมัติ)
- เมื่อการสแกนจบแล้ว (หรือกรณี Job ล้มเหลว) สามารถคลิกเลือกชื่อ Job ในแถบด้านบนของแท็บ **Real-time Logs** เพื่อเปิดดู **Job Log ย้อนหลัง** ที่บันทึกไว้ได้ทันที
- **สถานะ Live Stream:** ช่อง `SSE Log Stream` แสดง `connected` เมื่อเชื่อมต่อกับ Log สดได้ และจะเชื่อมต่อใหม่อัตโนมัติทุก 3 วินาทีหากขาดการเชื่อมต่อ (Log สดแสดงเฉพาะบรรทัดที่เกิดหลังเปิดหน้า ส่วน Log ย้อนหลังดูจาก Job ที่จบแล้ว)
- **Job ที่ยังไม่จบ:** หากเลือก Job ที่สถานะ `pending` (ยังรอคิว) หรือ `running` (กำลังรัน) ระบบจะแจ้งสถานะแทนการแสดง Log ย้อนหลัง เพราะ Log จะถูกบันทึกเมื่อ Job รันจบ ให้ดูผลลัพธ์สดที่แท็บ **Live Stream**
- เมื่อ Job รันจบ (`completed` / `failed`) หน้าเว็บจะโหลด Log ย้อนหลังของ Job นั้นให้อัตโนมัติ โดยไม่ต้องสลับแท็บเอง
- หากต้องการหยุดงานระหว่างรัน สามารถกดปุ่ม **Cancel Scan** ได้ทันที

### 6.2 Report Summary
- **การ์ดสรุปความรุนแรง:** แสดงจำนวนช่องโหว่แยกตาม `Critical`, `High`, `Medium`, `Low` และ `Info`
- **ตาราง Findings:** แสดงรายการช่องโหว่ที่พบ พร้อมชื่อเครื่องมือ, ระดับความรุนแรง, ไฟล์ และบรรทัดโค้ด สามารถกรองดูตามระดับความรุนแรงหรือค้นหาได้
- **ฐานข้อมูลช่องโหว่ของ Trivy:** ทุกสแกนใช้ชุดเดียวกันที่ระบบอัปเดตวันละครั้ง สแกนแรกหลังครบวันจึงช้ากว่าปกติเล็กน้อย บรรทัด `[trivy db]` ตอนต้น log ของ job บอกว่าโหลดมาเมื่อใด ถ้าขึ้น `WARNING` แปลว่าอัปเดตไม่สำเร็จและกำลังใช้ชุดเดิม (ไม่เกิน 7 วัน)
  - ใช้ได้กับ image `aquasec/trivy` โดยไม่ต้องแก้ YAML ยกเว้น job ที่กำหนด `--cache-dir` อื่นนอกจาก `/workspace/.trivy-cache` หรือกำหนดแหล่งฐานข้อมูล/ชุดกฎตรวจเอง (เช่น `TRIVY_DB_REPOSITORY`, `TRIVY_CHECKS_BUNDLE_REPOSITORY`) หรือสั่งให้อัปเดตเอง (`TRIVY_SKIP_DB_UPDATE: "false"`) จะโหลดฐานข้อมูลของตัวเอง ใส่ได้ทั้งใน `variables:` และ `script:` แต่ค่าในไฟล์ `trivy.yaml` ของ repo ระบบยังไม่ตรวจ
- รองรับการสรุปผลอัตโนมัติจากไฟล์ **SARIF 2.1.0**, **Semgrep JSON**, **Trivy JSON** (ครบทั้ง Vulnerabilities, Misconfigurations โดยข้ามรายการ `PASS`, Secrets โดยปิดบังค่า secret จริง และรายงานสะอาดที่ไม่มี `Results`) และ **Gitleaks JSON**

### 6.3 เทียบกับสแกนก่อนหน้า

การ์ด **เทียบกับสแกนก่อนหน้า** ในแท็บ Report Summary บอกว่าผลเปลี่ยนไปอย่างไร โดยเทียบกับสแกนที่สำเร็จครั้งล่าสุดก่อนหน้านั้นของโปรเจกต์และ branch เดียวกัน

| สถานะ | ความหมาย |
|---|---|
| **ใหม่** | พบในสแกนนี้ แต่ไม่มีในสแกนก่อนหน้า |
| **แก้แล้ว** | มีในสแกนก่อนหน้า แต่ไม่พบแล้ว |
| **คงเดิม** | พบทั้งสองสแกน |
| **เทียบไม่ได้** | เครื่องมือนั้นมีรายงานไม่ครบในสแกนใดสแกนหนึ่ง จึงไม่นับเป็นใหม่หรือแก้แล้ว |

- กดตัวเลขบนการ์ดหรือใช้ตัวกรองเหนือตาราง เพื่อดูเฉพาะสถานะนั้น
- โค้ดที่เลื่อนบรรทัดยังนับเป็นรายการเดิม แต่ถ้าย้ายหรือเปลี่ยนชื่อไฟล์ รายการจะขึ้นเป็น **แก้แล้ว** และ **ใหม่** พร้อมกัน
- ถ้า Pipeline หรือ Ignore Paths ของสองสแกนไม่เหมือนกัน การ์ดจะเตือน เพราะจำนวนอาจต่างจากการตั้งค่า ไม่ใช่จากโค้ด
- ถ้าเครื่องมือหนึ่งล้มในสแกนก่อนหน้า ระบบใช้สแกนที่เก่ากว่าซึ่งมีรายงานครบมาเทียบแทนเฉพาะเครื่องมือนั้น และบอกไว้บนการ์ด
- สแกนแรกของ branch ยังไม่มีอะไรให้เทียบ

### 6.4 Artifacts
- แท็บ **Artifacts (N)** แสดงรายการไฟล์ทั้งหมดที่ Job ประกาศไว้ใน `artifacts: paths:` ของ `.gitlab-ci.yml` โดยจะ **ทยอยปรากฏทันทีเมื่อแต่ละ Job ทำงานเสร็จ** ไม่ต้องรอให้ทุก Job ใน Pipeline จบก่อน (แสดงชื่อไฟล์, path, ประเภท และขนาดไฟล์)
  - หาก Job ถัดไปล้มเหลว, เกิด error กลางทาง หรือกด **Cancel Scan** ไฟล์ Artifacts ของ Job ที่เสร็จไปแล้วจะยังคงอยู่ให้ดาวน์โหลด/พรีวิวได้ตามปกติ
- ทุกไฟล์กดปุ่ม **Download** เพื่อดาวน์โหลดลงเครื่องได้ทันที เช่น `trivy-report.json`, `semgrep.sarif`, `.xml`, `.csv`, `.txt`
- ไฟล์ **`.html`** / **`.htm`** จะมีปุ่ม **Preview** เพิ่มเติม กดแล้วจะเปิดหน้าต่างพรีวิวขนาดใหญ่ขึ้นมาแสดงรายงาน HTML ได้ทันที
  - พรีวิวทำงานในกรอบ **Sandbox** จึง **ปิดการทำงานของ Script** และไม่สามารถเข้าถึง Session/Token ของ SentinelCI ได้ ถ้ารายงาน HTML ต้องใช้ JavaScript ในการแสดงผล (เช่น ตารางเรียงลำดับได้) อาจแสดงผลได้ไม่สมบูรณ์ ให้กด **Download** แล้วเปิดด้วยเบราว์เซอร์ในเครื่องแทน
  - กดปุ่ม **Esc** หรือปุ่ม **Close** หรือคลิกพื้นที่ว่างด้านนอกเพื่อปิดหน้าต่างพรีวิว
- รายการ Artifacts จะไม่แสดงไฟล์ Log ภายในของระบบ (`logs/`) และไฟล์ manifest ภายในที่ใช้ส่งข้อมูลไป DefectDojo
- **นโยบายเก็บข้อมูล (Retention):** หากผู้ดูแลระบบเปิดใช้การลบ Artifacts อัตโนมัติตามอายุ (`ARTIFACT_RETENTION_DAYS`) ไฟล์ของการสแกนที่เก่ากว่าเกณฑ์จะถูกลบเพื่อคืนพื้นที่ดิสก์ โดยหน้าเว็บจะแสดงข้อความแจ้งว่า **"ไฟล์ artifacts ของการสแกนนี้ถูกลบตามนโยบายเก็บข้อมูล"** แทน error — ทั้งนี้ **ผลสแกนล่าสุดที่สำเร็จของแต่ละโปรเจกต์จะถูกเก็บไว้เสมอ** ไม่ถูกลบ
- หากไม่มีไฟล์ในแท็บนี้ ให้ตรวจว่า `.gitlab-ci.yml` มีบล็อก `artifacts: paths:` ชี้ไปยังไฟล์ผลลัพธ์จริง และ Job นั้นรันจนสำเร็จ (หรือเป็น `allow_failure` ที่ยังสร้างไฟล์ได้)
- หน้า **Template Editor** (`/templates`) จะมีบล็อก `artifacts: paths: [trivy-report.json]` ให้อัตโนมัติในเทมเพลตเริ่มต้น เพื่อให้ได้ไฟล์รายงานตั้งแต่ครั้งแรก

### 6.5 DefectDojo และ SonarQube
- **SonarQube หรือ Registry ภายในองค์กร (IP วง Private):** Egress Allowlist ในหน้า `/settings` ใช้กับปลายทางสาธารณะเท่านั้น ปลายทางภายในต้องให้ผู้ดูแล Server เพิ่มชื่อ host ใน `EGRESS_INTERNAL_HOSTS` (ใช้ได้เฉพาะพอร์ต `80`/`443`)
  - Registry บางตัว (เช่น Harbor) ส่งต่อการดาวน์โหลดไฟล์ไปยัง host ของ Object Storage (เช่น MinIO) ต้องเพิ่มทั้งสอง host ถ้า log แจ้ง `Forbidden` ให้ดูชื่อ host ใน URL ที่ error
- **`sonar-scanner` กับ SonarQube ภายนอก Docker:** ต้องระบุ Proxy ให้ scanner โดยเพิ่ม `-Dsonar.scanner.proxyHost=egress-proxy -Dsonar.scanner.proxyPort=3128` ในคำสั่ง `sonar-scanner` (ไม่ต้องใส่เมื่อใช้ `http://sonarqube:9000` ของ `dev-sonar`)
- **ใบรับรอง HTTPS จาก CA ภายในองค์กร:** เครื่องมือสแกนใน Job Container อาจไม่เชื่อถือและแจ้ง error เรื่อง certificate
- หากระบบเชื่อมต่อ **DefectDojo** ไว้ (ตั้งค่าที่ `/settings` → **External DefectDojo Integration**) ผลสแกนจะถูกส่งขึ้น DefectDojo อัตโนมัติ และจะมีปุ่ม **Open in DefectDojo** เพื่อเข้าไปทำ Triage, Dedupe หรือ Assign งานให้ทีม Dev ต่อได้ทันที
  - **สร้าง Product และ Engagement อัตโนมัติ:** ถ้าปล่อยช่อง **Default Product Name** ว่าง แต่ละโปรเจกต์จะมี Product ของตัวเองใน DefectDojo ชื่อ `ชื่อโปรเจกต์ (repo) #รหัส` เช่น `mimi (github.com/tichakon/mimi) #1a2b3c4d` ภายใต้ Product Type `SentinelCI` และใช้ **1 Engagement ต่อ 1 Branch** (`CI/CD - <branch>`) โปรเจกต์ที่สร้างก่อนระบบนี้อาจยังใช้ชื่อเดิม เช่น `mimi`
  - **ใช้ Product เดียวทั้งระบบ:** ถ้ากรอก **Default Product Name** ทุกโปรเจกต์จะเข้า Product นั้น โดยแยก Engagement ตามโปรเจกต์ เช่น `CI/CD - main [mimi-1a2b3c4d]` ผลของโปรเจกต์หนึ่งจึงไม่ปิดช่องโหว่ของอีกโปรเจกต์
  - **ชื่อใน DefectDojo และ SonarQube ไม่เปลี่ยนตามชื่อโปรเจกต์:** ระบบกำหนดชื่อครั้งเดียวตอนสร้างโปรเจกต์ ชื่อซ้ำหรือชื่อภาษาไทยล้วนจึงไม่ทำให้ผลปนกัน และเปลี่ยนชื่อโปรเจกต์แล้วประวัติยังต่อเนื่อง ระบบจะเริ่ม Product และ SonarQube project ใหม่ในสองกรณี คือเปลี่ยน Repository URL ไปยัง repo อื่น หรือลบโปรเจกต์แล้วสร้างใหม่ ของเดิมยังอยู่ใน DefectDojo และ SonarQube แต่ไม่อัปเดตต่อ
  - **อย่าตั้ง `SONAR_PROJECT_PREFIX` หรือ `sonar.projectKey` เป็นค่าตายตัวใน Template ที่หลายโปรเจกต์ใช้:** ทุกโปรเจกต์จะเขียนทับผลกันใน SonarQube ให้ใช้ `${CI_PROJECT_PATH_SLUG}` แทน
  - **repo เดียวกันแต่คนละโปรเจกต์:** ผลจะแยกกัน ถ้าทีมต้องการผลชุดเดียว ให้แชร์โปรเจกต์แทนการสร้างซ้ำ
  - **ปิดช่องโหว่ที่แก้แล้วอัตโนมัติ:** ระบบอัปเดตผลด้วย `/api/v2/reimport-scan/` แยก Test ตามเครื่องมือ (Semgrep, Trivy, Gitleaks) เพื่อไม่ให้ Engagement บวม
  - **รัน DefectDojo บนเครื่องเดียวสำหรับทดสอบ:** เปิดด้วย `docker compose --profile dev-dojo up -d` แล้วเข้าที่ `http://localhost:8081/login` (บัญชีเริ่มต้น `admin` / `admin1234!`) และกรอก DefectDojo URL ในหน้า Settings เป็น `http://defectdojo-nginx:8080` (ลิงก์ปุ่มบนหน้าเว็บจะชี้มาที่ `http://localhost:8081` ให้อัตโนมัติผ่าน `DEFECTDOJO_PUBLIC_URL`)
  - **ปรับ Semgrep `fingerprint` อัตโนมัติ:** เมื่อรัน Semgrep โดยไม่ได้ล็อกอิน (เช่น `--config=auto`) Semgrep จะใส่ค่า `fingerprint` เป็น `"requires login"` ซ้ำทุกข้อ ทำให้ DefectDojo ยุบ/ปิด Finding ผิดพลาด — Worker ของ SentinelCI จะสร้าง `fingerprint` ใหม่แบบกำหนดแน่นอน (`sha256` จาก `check_id|path|line|col`) ลงไฟล์แยก `*.dojo-normalized.json` สำหรับส่งขึ้น DefectDojo ให้อัตโนมัติโดย **ไม่แก้ไขไฟล์ต้นฉบับ** ที่ผู้ใช้ดาวน์โหลด (และหาก Pipeline มี `fingerprint` จริงที่ไม่ซ้ำอยู่แล้ว ระบบจะใช้ค่าเดิมไม่เขียนทับ) จึงไม่จำเป็นต้องใส่สคริปต์สร้าง fingerprint เองใน `.gitlab-ci.yml` — *ข้อจำกัด:* หากบรรทัดโค้ดเลื่อน ค่า fingerprint ที่สร้างจากเลขบรรทัดจะเปลี่ยนตาม และผลเก่าที่ค้างเป็น Mitigated ใน DefectDojo จะไม่ถูกแก้ย้อนหลังอัตโนมัติ
- หากส่งขึ้น DefectDojo ไม่สำเร็จชั่วคราว สามารถกดปุ่ม **Retry DefectDojo Sync** ได้โดยไม่ต้องสแกนใหม่
- **ดาวน์โหลดรายงานระดับ Engagement (HTML / PDF / CSV):** เมื่อผลสแกนถูกเชื่อมกับ Engagement บน DefectDojo แล้ว สามารถกดปุ่ม **Report HTML**, **Report PDF** หรือ **Report CSV** ข้างปุ่ม **Open DefectDojo** บนหน้า `/scans/[id]` เพื่อดึงรายการ Active Findings ทั้งหมดของ Branch นั้นมาเป็นไฟล์ดาวน์โหลดได้ทันที (ผ่าน `GET /api/scans/:id/engagement-report?format=html|pdf|csv`)
  - **HTML / PDF** มี Executive Summary (จำนวนตาม Severity), รายชื่อเครื่องมือที่สแกน และตารางรายละเอียด Findings
  - **CSV** เหมาะสำหรับเปิดใน Excel หรือ Google Sheets เพื่อกรองและนับต่อ มีคอลัมน์ Severity, Title, Status, File, Line, CWE, Tool, Description, Mitigation, Finding ID และ Test ID ไฟล์มี BOM ภาษา UTF-8 จึงแสดงภาษาไทยได้ถูกต้องเมื่อเปิดใน Excel
  - ระบบจะเติมเครื่องหมาย `'` หน้าค่าที่ขึ้นต้นด้วย `=`, `+`, `-`, `@` เพื่อป้องกันสูตรอันตราย (CSV Injection) ดังนั้นข้อความบางช่องอาจมี `'` นำหน้า
- หาก Pipeline มี Job ของ **SonarQube** จะมีลิงก์ **Open in SonarQube** ให้กดเปิดดูผลบน SonarQube Server ได้จากหน้าเดียวกัน

---

## 7. ตั้งเวลาสแกน

ให้ระบบสแกนเองทุกวันหรือทุกสัปดาห์ เพื่อพบช่องโหว่ที่เพิ่งประกาศแม้โค้ดไม่เปลี่ยน ผู้แก้ไขและเจ้าของโปรเจกต์ตั้งได้ ผู้ชมเห็นอย่างเดียว

1. เปิดหน้าโปรเจกต์ ไปที่การ์ด **ตั้งเวลาสแกน** แล้วกด **+ เพิ่มเวลา**
2. เลือกความถี่ เวลา และเขตเวลา (ค่าเริ่มต้นมาจาก Admin ปกติคือ `Asia/Bangkok`)
3. ตรวจ Branch, Template และ Credential แล้วกด **บันทึก**

โปรเจกต์หนึ่งมีได้ 10 ตาราง เช่น สแกน `main` ทุกคืนและ `develop` ทุกวันจันทร์ สแกนที่เริ่มเองมีป้าย **ตั้งเวลา** ในประวัติ

### ผู้รับผิดชอบตารางเวลา

คนที่บันทึกหรือเปิดตารางครั้งล่าสุดคือ **ผู้รับผิดชอบ** สแกนจะใช้สิทธิ์ Git Credential และ Scanner Secret ของคนนั้น เหมือนเขากดสแกนเอง การปิดตารางไม่เปลี่ยนผู้รับผิดชอบ

ก่อนสแกนทุกครั้ง ระบบตรวจสิทธิ์ใหม่และหยุดตารางพร้อมบอกเหตุผล ถ้า

- ผู้รับผิดชอบถูกลบบัญชี ออกจากโปรเจกต์ หรือเหลือสิทธิ์ผู้ชม
- Credential หรือ Template ที่เลือกถูกลบ หรือผู้รับผิดชอบใช้ Credential นั้นไม่ได้แล้ว
- URL ของ repo เปลี่ยนไป

ให้ผู้แก้ไขหรือเจ้าของกด **แก้ไข** ตรวจค่า แล้วกด **บันทึก** เพื่อเริ่มใหม่ในชื่อของตัวเอง

### เวลาที่สแกนเริ่มจริง

- สแกนเข้าคิวภายในไม่กี่สิบวินาทีหลังถึงเวลา ถ้ามีสแกนอื่นเต็มคิวอยู่ก็จะรอตามลำดับ
- ถ้าสแกนรอบก่อนของตารางเดียวกันยังไม่จบ รอบนี้จะถูกข้าม
- ถ้าระบบปิดอยู่ตอนถึงเวลา จะสแกนหนึ่งครั้งเมื่อระบบกลับมา แม้พลาดไปหลายรอบ

---

## 8. การแจ้งเตือน

ส่งข้อความเมื่อสแกนจบ โดยตั้งแยกตามโปรเจกต์ เจ้าของโปรเจกต์และ Admin ตั้งได้ สมาชิกคนอื่นเห็นว่ามีช่องทางใด แต่ไม่เห็น URL หรืออีเมลผู้รับ

1. เปิดหน้าโปรเจกต์ ไปที่การ์ด **การแจ้งเตือน** แล้วกด **+ เพิ่มช่องทาง**
2. เลือกประเภท ตั้งชื่อ และใส่ปลายทาง
3. เลือกเหตุการณ์ แล้วกด **บันทึก**
4. กด **ทดสอบ** และตรวจว่าข้อความไปถึงจริง

| เหตุการณ์ | ส่งเมื่อ |
|---|---|
| **สแกนไม่สำเร็จ** | สแกนจบด้วยสถานะ `failed` |
| **พบ Critical หรือ High ใหม่** | มีรายการใหม่เมื่อ[เทียบกับสแกนก่อนหน้า](#63-เทียบกับสแกนก่อนหน้า) สแกนแรกของ branch จึงไม่ส่งเหตุการณ์นี้ |
| **สแกนจบทุกครั้ง** | สแกนจบ ไม่ว่าสำเร็จหรือไม่ |

สแกนที่ถูกยกเลิกไม่ส่งข้อความ และถ้าเกิดหลายเหตุการณ์พร้อมกัน ช่องทางหนึ่งได้รับข้อความเดียว

### Microsoft Teams

1. ใน Teams เปิดเมนูของ Channel แล้วเลือก **Workflows**
2. ใช้แม่แบบที่โพสต์ลง Channel เมื่อได้รับ Webhook แล้วคัดลอก URL ที่ได้
3. นำ URL มาใส่ในช่องทางประเภท **Microsoft Teams**

### Webhook

ระบบส่ง `POST` เป็น JSON และถือว่าสำเร็จเมื่อปลายทางตอบรหัส 2xx ตัวอย่างข้อมูล

```json
{
  "version": 1,
  "test": false,
  "events": ["new_critical_high"],
  "project": { "id": "…", "name": "my-app" },
  "scan": {
    "id": "…",
    "branch": "main",
    "commitSha": "…",
    "status": "completed",
    "trigger": "schedule",
    "finishedAt": "2026-12-29T19:04:11.000Z",
    "url": "https://sentinel.example.com/scans/…"
  },
  "severity": { "critical": 1, "high": 2, "medium": 5, "low": 0, "info": 0, "total": 8 },
  "newFindings": { "critical": 1, "high": 0, "uncompared": 0 },
  "warnings": []
}
```

`newFindings` เป็น `null` เมื่อไม่มีสแกนก่อนหน้าให้เทียบ และ `severity` เป็น `null` เมื่อสแกนจบก่อนได้ผล ส่วน `warnings` เป็น `pipeline_changed` หรือ `ignore_paths_changed` เมื่อการตั้งค่าต่างจากสแกนก่อนหน้า ปลายทางอาจได้รับข้อความซ้ำได้ในบางกรณี ให้ใช้ `scan.id` ตรวจ

### อีเมล

ใช้ได้เมื่อผู้ดูแลเซิร์ฟเวอร์ตั้งค่า SMTP แล้ว ใส่ผู้รับได้ช่องทางละ 10 ราย และอาจถูกจำกัดโดเมน ผู้รับทุกคนในช่องทางเดียวกันเห็นอีเมลของกันและกัน

### ความปลอดภัยและการส่งซ้ำ

- ข้อความมีเฉพาะชื่อโปรเจกต์ branch สถานะ จำนวนช่องโหว่ และลิงก์ ไม่มีโค้ดหรือรายละเอียดช่องโหว่ ผู้รับต้องมีสิทธิ์ในโปรเจกต์จึงเปิดลิงก์ได้
- ใครมี URL ของ Webhook ก็โพสต์ลงช่องนั้นได้ ระบบจึงเก็บแบบเข้ารหัสและไม่แสดงอีก ถ้าต้องการเปลี่ยนให้ใส่ URL ใหม่
- URL ต้องเป็น `https` และอยู่นอกเครือข่ายภายใน เว้นแต่ผู้ดูแลเซิร์ฟเวอร์อนุญาต host นั้น
- ถ้าส่งไม่สำเร็จเพราะปลายทางล่มชั่วคราว ระบบลองใหม่อีก 4 ครั้ง (หลัง 1, 5, 30 นาที และ 2 ชั่วโมง) ผลล่าสุดแสดงบนการ์ด และการส่งไม่สำเร็จไม่กระทบผลสแกน

---

## 9. Dashboard

หน้าแรก (`/`) สรุปทุกโปรเจกต์

- ข้อมูลใน Dashboard รวมทุกโปรเจกต์ที่คุณเป็นสมาชิก (Admin เห็นทั้งหมด)
- หน้า **Dashboard** แสดงการ์ดสรุป 4 ใบ ได้แก่
  - **Projects Scanned** จำนวนโปรเจกต์ที่เคยสแกนแล้ว
  - **Active (Queued / Running)** จำนวนการสแกนที่กำลังรออยู่หรือรันอยู่
  - **Projects with Completed Scan** จำนวนโปรเจกต์ที่มีผลสแกนสำเร็จอย่างน้อย 1 ครั้ง
  - **Critical + High (Latest per Project)** ผลรวม Critical และ High โดยนับ **เฉพาะผลสแกนที่สำเร็จล่าสุดของแต่ละโปรเจกต์** เท่านั้น
- การสแกนซ้ำโปรเจกต์เดิมจะ **แทนที่** ตัวเลขของโปรเจกต์นั้น ไม่ได้บวกเพิ่มจากครั้งก่อน ดังนั้นตัวเลขจะไม่พุ่งขึ้นเรื่อย ๆ เพียงเพราะสแกนซ้ำ
- ถ้าโปรเจกต์ล่าสุดกำลังรันหรือสแกนล้มเหลว ระบบจะยังใช้ผลสำเร็จครั้งล่าสุดก่อนหน้า (ถ้ามี) ในการคำนวณ และโปรเจกต์ที่ยังไม่เคยสแกนสำเร็จจะไม่ถูกนับในการ์ด Critical + High
- ตารางรายการสแกนล่าสุดด้านล่างแสดงประวัติการสแกนทุกครั้งพร้อมระบบ **แบ่งหน้า (Pagination)** ที่เลือกจำนวนรายการต่อหน้าได้ (`10 / 20 / 50`) โดยรายการที่ถูกใช้คำนวณการ์ดจะมีป้าย **Latest** กำกับ
- คลิกที่ URL หรือปุ่ม **View Details** เพื่อย้อนดู Log และ Report Summary ของการสแกนครั้งนั้น

---

## 10. SonarQube

SentinelCI รองรับทั้งการเชื่อมต่อกับ **SonarQube / SonarCloud ภายนอก** และการเปิด **SonarQube Community Edition** บนเครื่องเดียวผ่าน Docker Compose profile `dev-sonar`

### 10.1 เปิด SonarQube Community Edition สำหรับทดสอบบนเครื่องเดียว
**ขั้นตอนบังคับก่อนบูต:** SonarQube (Elasticsearch ภายใน) ต้องการค่า `vm.max_map_count` อย่างน้อย `524288` มิฉะนั้นฐานข้อมูลจะสร้างไม่สำเร็จและ container หยุดทำงาน
- **Docker Desktop บน Windows (WSL2):** รันใน PowerShell `wsl -d docker-desktop sysctl -w vm.max_map_count=524288`
- **Linux:** รัน `sudo sysctl -w vm.max_map_count=524288`

```bash
docker compose --profile dev-sonar up -d
```
- เข้าใช้งานได้ที่ `http://localhost:9000` (ครั้งแรกอาจใช้เวลาบูตประมาณ 1–2 นาที และใช้ RAM ~2 GB)
- ค่าเริ่มต้น login ครั้งแรกคือ `admin` / `admin` ระบบ SonarQube จะให้ตั้งรหัสผ่านใหม่ (ห้ามใช้รหัสเริ่มต้นนี้บนเครื่องที่เข้าถึงจากภายนอก)
- หากเปิดให้เข้าจาก URL อื่นที่ไม่ใช่ `http://localhost:9000` ให้ตั้งค่าตัวแปร `SONARQUBE_PUBLIC_URL` ใน environment ของ `worker`

### 10.2 สร้าง Token และตั้งค่า Policy ใน `/settings`
1. บน SonarQube ไปที่ **My Account → Security → Generate Tokens** สร้าง **User Token** (สำหรับใช้ทั้ง `sonarqube-scan` และ `sonarqube-export` ผ่าน REST API)
2. ใน SentinelCI ไปที่ `/settings` → **Credentials Vault** → กดเพิ่ม Secret ประเภท `scanner_secret` เลือก Preset **SonarQube Token** แล้วใส่:
   - `SONAR_TOKEN`: Token ที่สร้างจาก SonarQube
   - `SONAR_HOST_URL`: `http://sonarqube:9000` (สำหรับ `dev-sonar` ภายใน Docker) หรือ URL ของ SonarQube/SonarCloud จริง

   แล้วเลือก Secret นี้ในการ์ด **Secret ที่ใช้ตอนสแกน** ของโปรเจกต์ที่จะสแกน
3. ใน `/settings` → **Image Allowlist** เพิ่ม:
   - `sonarsource/sonar-scanner-cli:*` (สำหรับรันสแกน)
   - `python:3.12-alpine` (หากต้องการใช้ Job `sonarqube-export` เพื่อสร้างไฟล์รายงาน `.json` และ `.html`)

### 10.3 ตัวอย่าง `.gitlab-ci.yml` สำหรับ `sonarqube-scan` และ `sonarqube-export`
Job Container ของ SentinelCI ทำงานแบบ `ReadonlyRootfs: true` และชี้ `/tmp` เป็น tmpfs ขนาด 512 MB ดังนั้นควรตั้ง `SONAR_USER_HOME=/workspace/.sonar` และลบทิ้งตอนจบเพื่อไม่ให้เต็ม `/tmp` และไม่หลุดเป็น artifact:

```yaml
stages:
  - scan
  - export

sonarqube-scan:
  stage: scan
  image:
    name: sonarsource/sonar-scanner-cli:latest
    entrypoint: [""]
  variables:
    SONAR_USER_HOME: "/workspace/.sonar"
  script:
    - SAFE_BRANCH=$(echo "${CI_COMMIT_BRANCH:-main}" | tr -cs 'a-zA-Z0-9._-' '-' | sed 's/^-//;s/-$//')
    - PROJECT_SLUG="${SONAR_PROJECT_PREFIX:-${CI_PROJECT_PATH_SLUG:-my-app}}"
    - PROJECT_LABEL="${SONAR_PROJECT_PREFIX:-${CI_PROJECT_NAME:-my-app}}"
    - PROJECT_KEY="${PROJECT_SLUG}-${SAFE_BRANCH}"
    - echo "${PROJECT_KEY}" > .sonar-project-key
    # SonarQube ภายนอก Docker: เพิ่ม -Dsonar.scanner.proxyHost=egress-proxy -Dsonar.scanner.proxyPort=3128
    - sonar-scanner -Dsonar.projectKey="${PROJECT_KEY}" -Dsonar.projectName="${PROJECT_LABEL} (${CI_COMMIT_BRANCH:-main})" -Dsonar.sources=. -Dsonar.host.url="${SONAR_HOST_URL}"
  after_script:
    - rm -rf /workspace/.sonar

sonarqube-export:
  stage: export
  image:
    name: python:3.12-alpine
    entrypoint: [""]
  script:
    - |
      python3 - <<'PY'
      import base64, html, json, os, re, sys, time, urllib.parse, urllib.request

      host = os.environ.get("SONAR_HOST_URL", "http://sonarqube:9000").rstrip("/")
      token = os.environ["SONAR_TOKEN"]
      if os.path.exists(".sonar-project-key"):
          project_key = open(".sonar-project-key", encoding="utf-8").read().strip()
      else:
          prefix = os.environ.get("SONAR_PROJECT_PREFIX") or os.environ.get("CI_PROJECT_PATH_SLUG") or "my-app"
          safe_branch = re.sub(r"[^a-zA-Z0-9._-]+", "-", os.environ.get("CI_COMMIT_BRANCH", "main")).strip("-")
          project_key = f"{prefix}-{safe_branch}"
      auth = base64.b64encode(f"{token}:".encode("utf-8")).decode("ascii")  # SonarQube user token ใช้ Basic auth (token เป็น username, password ว่าง)
      headers = {"Authorization": f"Basic {auth}"}

      def fetch_json(path):
          req = urllib.request.Request(f"{host}{path}", headers=headers)
          with urllib.request.urlopen(req, timeout=30) as resp:
              return json.loads(resp.read().decode("utf-8"))

      # 1) รอ Compute Engine ประมวลผลเสร็จจาก .scannerwork/report-task.txt
      task_id = None
      report_task = ".scannerwork/report-task.txt"
      if os.path.exists(report_task):
          with open(report_task, encoding="utf-8") as f:
              for line in f:
                  if line.startswith("ceTaskId="):
                      task_id = line.split("=", 1)[1].strip()
                      break
      if task_id:
          for _ in range(60):
              status = fetch_json(f"/api/ce/task?id={urllib.parse.quote(task_id)}").get("task", {}).get("status")
              if status == "SUCCESS":
                  break
              if status in ("FAILED", "CANCELED"):
                  raise SystemExit(f"SonarQube CE task ended with status: {status}")
              time.sleep(2)

      # 2) อ่าน Measures และ Quality Gate ก่อน เพื่อใช้เป็นจำนวนที่คาดหวัง (Measures พร้อมก่อนดัชนีค้นหา Issue)
      q_key = urllib.parse.quote(project_key)
      measures = fetch_json(f"/api/measures/component?component={q_key}&metricKeys=bugs,vulnerabilities,code_smells,security_hotspots,coverage,duplicated_lines_density")
      qgate = fetch_json(f"/api/qualitygates/project_status?projectKey={q_key}").get("projectStatus", {})
      measure_map = {m.get("metric"): m.get("value") for m in measures.get("component", {}).get("measures", [])}

      def to_int(value):
          try:
              return int(float(value))
          except (TypeError, ValueError):
              return 0

      # Code Smells เป็นเรื่องคุณภาพโค้ด และมักมีจำนวนมากจนชนเพดาน 10,000 ของ SonarQube จึงข้ามเป็นค่าเริ่มต้น
      # เปิดได้ด้วย SONAR_INCLUDE_CODE_SMELLS=true
      include_smells = os.environ.get("SONAR_INCLUDE_CODE_SMELLS", "false").strip().lower() in ("1", "true", "yes")
      issue_types = ("BUG", "VULNERABILITY", "CODE_SMELL") if include_smells else ("BUG", "VULNERABILITY")
      expected_issues = sum(to_int(measure_map.get(k)) for k in (("bugs", "vulnerabilities", "code_smells") if include_smells else ("bugs", "vulnerabilities")))
      expected_hotspots = to_int(measure_map.get("security_hotspots"))

      # 3) รอให้ดัชนีค้นหา (Elasticsearch) ตามทัน Measures — โปรเจกต์ใหญ่ CE จบแล้วแต่ /api/issues/search ยังคืนค่าว่างได้
      def issue_total():
          return fetch_json(f"/api/issues/search?components={q_key}&resolved=false&types={','.join(issue_types)}&ps=1").get("paging", {}).get("total", 0)

      def hotspot_total():
          return fetch_json(f"/api/hotspots/search?project={q_key}&status=TO_REVIEW&ps=1").get("paging", {}).get("total", 0)

      index_wait_sec = int(os.environ.get("SONAR_INDEX_WAIT_SEC", "600"))
      deadline = time.time() + index_wait_sec
      while True:
          got_issues, got_hotspots = issue_total(), hotspot_total()
          if got_issues >= expected_issues and got_hotspots >= expected_hotspots:
              break
          if time.time() >= deadline:
              print(f"WARNING: index not caught up after {index_wait_sec}s (issues {got_issues}/{expected_issues}, hotspots {got_hotspots}/{expected_hotspots}); exporting what is available", file=sys.stderr)
              break
          print(f"Waiting for SonarQube index: issues {got_issues}/{expected_issues}, hotspots {got_hotspots}/{expected_hotspots}")
          time.sleep(15)

      # 4) ดึงเฉพาะ Issue ที่ยังไม่ถูกแก้ (resolved=false) แยกตาม severity x type เพื่อเลี่ยงเพดาน 10,000 ผลลัพธ์ของ SonarQube
      issues, seen_keys = [], set()
      for sev in ("BLOCKER", "CRITICAL", "MAJOR", "MINOR", "INFO"):
          for typ in issue_types:
              page = 1
              while page <= 20:
                  data = fetch_json(f"/api/issues/search?components={q_key}&resolved=false&severities={sev}&types={typ}&ps=500&p={page}")
                  batch = data.get("issues", [])
                  for item in batch:
                      if item.get("key") not in seen_keys:
                          seen_keys.add(item.get("key"))
                          issues.append(item)
                  total = data.get("paging", {}).get("total", 0)
                  if not batch or page * 500 >= total:
                      break
                  page += 1
              if page >= 20 and total > 10000:
                  print(f"WARNING: {sev}/{typ} has {total} issues; SonarQube returns at most 10000 per query, the rest are not exported", file=sys.stderr)

      # 5) ดึง Security Hotspots ที่ยังรอ Review ทุกหน้า
      hotspots, page = [], 1
      while page <= 20:
          data = fetch_json(f"/api/hotspots/search?project={q_key}&status=TO_REVIEW&ps=500&p={page}")
          batch = data.get("hotspots", [])
          hotspots.extend(batch)
          if not batch or page * 500 >= data.get("paging", {}).get("total", 0):
              break
          page += 1
      print(f"SonarQube reports {expected_issues} open issues (types: {','.join(issue_types)}) / {expected_hotspots} hotspots; exported {len(issues)} / {len(hotspots)}")

      payload = {
          "projectKey": project_key,
          "qualityGate": qgate,
          "measures": measures.get("component", {}).get("measures", []),
          "issues": issues,
          "hotspots": hotspots,
      }
      with open("sonarqube-issues.json", "w", encoding="utf-8") as f:
          json.dump(payload, f, indent=2)

      # 3) สร้างรายงาน HTML (escape HTML ทุกค่า และไม่พิมพ์ SONAR_TOKEN)
      rows = []
      for i in issues:
          rows.append(
              f"<tr><td>{html.escape(str(i.get('severity','')))}</td>"
              f"<td>{html.escape(str(i.get('type','')))}</td>"
              f"<td>{html.escape(str(i.get('rule','')))}</td>"
              f"<td>{html.escape(str(i.get('component','')))}:{html.escape(str(i.get('line','')))}</td>"
              f"<td>{html.escape(str(i.get('message','')))}</td></tr>"
          )
      # Security Hotspots: เรียงตามความน่าจะเป็น (HIGH ก่อน) แล้วแสดงเป็นตารางแยกใต้ตาราง Issues
      prob_rank = {"HIGH": 0, "MEDIUM": 1, "LOW": 2}
      hotspot_rows = []
      for h in sorted(hotspots, key=lambda x: prob_rank.get(str(x.get("vulnerabilityProbability", "")).upper(), 3)):
          hotspot_rows.append(
              f"<tr><td>{html.escape(str(h.get('vulnerabilityProbability','')))}</td>"
              f"<td>{html.escape(str(h.get('securityCategory','')))}</td>"
              f"<td>{html.escape(str(h.get('ruleKey','')))}</td>"
              f"<td>{html.escape(str(h.get('component','')))}:{html.escape(str(h.get('line','')))}</td>"
              f"<td>{html.escape(str(h.get('message','')))}</td></tr>"
          )
      html_doc = (
          "<!doctype html><meta charset='utf-8'><title>SonarQube Report</title>"
          f"<h1>SonarQube Report: {html.escape(project_key)}</h1>"
          f"<p>Quality Gate: <strong>{html.escape(str(qgate.get('status','UNKNOWN')))}</strong> "
          f"| Issues: {len(issues)} | Hotspots: {len(hotspots)}</p>"
          "<table border='1' cellspacing='0' cellpadding='6'>"
          "<thead><tr><th>Severity</th><th>Type</th><th>Rule</th><th>Location</th><th>Message</th></tr></thead>"
          f"<tbody>{''.join(rows)}</tbody></table>"
          f"<h2>Security Hotspots ({len(hotspots)})</h2>"
          "<table border='1' cellspacing='0' cellpadding='6'>"
          "<thead><tr><th>Probability</th><th>Category</th><th>Rule</th><th>Location</th><th>Message</th></tr></thead>"
          f"<tbody>{''.join(hotspot_rows)}</tbody></table>"
      )
      with open("sonarqube-report.html", "w", encoding="utf-8") as f:
          f.write(html_doc)
      print(f"Exported {len(issues)} issues and {len(hotspots)} hotspots.")
      PY
  artifacts:
    paths:
      - sonarqube-issues.json
      - sonarqube-report.html
```

### 10.4 การดูผลบนหน้า `/scans/[id]`
- เมื่อ Job `sonarqube-scan` รันสำเร็จ Worker จะดึงลิงก์ Dashboard จาก Log ของ `sonar-scanner` และแปลง host ภายใน (`http://sonarqube:9000`) เป็น `SONARQUBE_PUBLIC_URL` อัตโนมัติ ทำให้ปุ่ม **Open SonarQube** ปรากฏขึ้นในหน้า `/scans/[id]`
- หากมีไฟล์ `sonarqube-issues.json` ใน `artifacts.paths` ระบบจะอ่านและสรุปจำนวน Severity ขึ้นใน **Read-only Report Summary** ด้วย และสามารถเปิดดูหรือดาวน์โหลด `sonarqube-report.html` ได้จากส่วน Artifacts
- **ส่งผล SonarQube เข้า DefectDojo อัตโนมัติ:** เมื่อเปิดการเชื่อมต่อ DefectDojo ไว้แล้ว ระบบจะส่ง Issues และ Security Hotspots จาก `sonarqube-issues.json` ไปยัง DefectDojo ด้วยรูปแบบ **Generic Findings Import** โดยจะปรากฏเป็น Test ชื่อ **SonarQube** ภายใต้ Engagement `CI/CD - <branch>` ของ Product เดิม
  - ระบบจะสร้างไฟล์ `sonarqube-issues.dojo-generic.json` (ไฟล์ที่ส่งจริง) ไว้ในส่วน Artifacts ด้วย ดาวน์โหลดเพื่อตรวจสอบได้
  - สแกนซ้ำจะไม่สร้าง Finding ซ้ำ เพราะใช้ Key ของ SonarQube เป็นตัวระบุ และการปิด Finding เก่าจะจำกัดเฉพาะ Test ของ SonarQube (Finding ของ Semgrep, Trivy, Gitleaks ไม่ถูกปิดจากการสแกน SonarQube)
  - หาก Export ไม่มี Issue หรือ Hotspot ระบบจะไม่สร้าง Test ใหม่ใน DefectDojo
  - หากส่งไม่สำเร็จ สามารถกด **Retry DefectDojo Sync** ได้โดยไม่ต้องสแกนใหม่

---

## 11. EOL และความพร้อมของโปรเจกต์

เมื่อ Worker ทำการ `git clone` เสร็จ ระบบจะตรวจสอบเวอร์ชันของเทคโนโลยีที่โปรเจกต์ใช้อยู่แบบอ่านไฟล์อย่างเดียว (ไม่รันโค้ดของ repo และไม่ต่ออินเทอร์เน็ตออกภายนอก) โดยใช้ข้อมูล Snapshot วันหมดอายุ (EOL / EOS) ที่ฝังในระบบ แล้วแสดงผลเป็นการ์ด **EOL / EOS Status** บนหน้า `/scans/[id]`

- **ไฟล์และเทคโนโลยีที่รองรับ (ข้อมูลจาก `endoflife.date` แบบ Offline Snapshot — อัปเดตได้ด้วย `node scripts/update-eol-snapshot.mjs`):**
  - **Node.js & JS/TS:** `package.json` (`engines.node`, `next`, `react`, `vue`, `@angular/core`, `nuxt`, `bootstrap`), `.nvmrc`, `.node-version`
  - **Python:** `pyproject.toml` (`requires-python`, `django`), `requirements*.txt` (`django`), `.python-version`, `runtime.txt`
  - **Go:** `go.mod` (`go`)
  - **PHP:** `composer.json` (`php`, `laravel/framework`, `symfony/framework-bundle`)
  - **Java:** `pom.xml` (`java.version`, `spring-boot-starter-parent`)
  - **Ruby:** `.ruby-version`, `Gemfile` (`ruby`, `rails`)
  - **.NET:** `*.csproj` / `*.fsproj` / `*.vbproj` และ `Directory.Build.props` (`<TargetFramework>` / `<TargetFrameworks>` เช่น `net8.0`, `net6.0-windows`, `netcoreapp3.1`), `global.json` (`sdk.version`) — แสดง 1 แถวต่อ 1 เวอร์ชัน .NET (ข้าม `netstandard` และ .NET Framework เช่น `net48` ที่ยังไม่มีข้อมูลวงจรชีวิตในระบบ)
  - **Docker Base Image:** `Dockerfile*` (`FROM <image>:<tag>`) และ `docker-compose*.yml` (`image: <image>:<tag>`) เช่น `node`, `python`, `golang`, `php`, `ruby`, `mcr.microsoft.com/dotnet/{sdk,aspnet,runtime}`, `eclipse-temurin`, `alpine`, `debian`, `ubuntu`, `postgres`, `mysql`, `mariadb`, `mongo`, `redis`, `nginx`
- **สถานะที่แสดง:**
  - **EOL (หมดอายุแล้ว):** เลยวันสิ้นสุดการสนับสนุน (End-of-Life) แล้ว
  - **EOS เร็ว ๆ นี้:** จะหมดอายุภายใน **180 วัน** (~6 เดือน)
  - **Supported:** ยังอยู่ในระยะสนับสนุน
  - **Unknown:** ไม่พบข้อมูลวันหมดอายุของเวอร์ชันนี้ใน Snapshot (แสดงเพื่ออ้างอิงเท่านั้น)

### ความพร้อมของโปรเจกต์

ระบบยังตรวจว่า repo ขาดไฟล์สำคัญหรือมีไฟล์ที่ไม่ควรอยู่หรือไม่ แล้วแสดงการ์ด **ความพร้อมของโปรเจกต์** ต่อจากการ์ด EOL / EOS โดยแสดงเฉพาะข้อที่ต้องแก้ กด **ดูทั้งหมด** เพื่อดูข้อที่ผ่านและข้อที่ไม่เกี่ยวข้อง

| ตรวจอะไร | ระดับ | เหตุผล |
|---|---|---|
| Node.js มี dependency แต่ไม่มี lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `bun.lock`) | สำคัญ | Trivy หาช่องโหว่ใน dependency ไม่ได้ ผลจึงอาจดูเหมือนไม่มีปัญหา |
| Python ไม่ระบุเวอร์ชันแบบ `==` และไม่มี lockfile (`uv.lock`, `poetry.lock`, `pdm.lock`, `Pipfile.lock`) | สำคัญ | เหตุผลเดียวกับ Node.js |
| มีไฟล์ `.env` ที่มีค่าอยู่ใน repo (ไม่นับ `.env.example` และไฟล์ตัวอย่างอื่น) | สำคัญ | อาจมีรหัสผ่านหรือ token — ระบบแสดงเฉพาะตำแหน่งไฟล์ ไม่แสดงและไม่เก็บค่าข้างใน |
| ไม่มี `.gitignore` ที่โฟลเดอร์แรกของ repo | แนะนำ | กันไฟล์ลับหลุดขึ้น Git |
| `Dockerfile` คัดลอกไฟล์จาก repo แต่ไม่มี `.dockerignore` | แนะนำ | กันไฟล์ลับติดเข้าไปใน image |

- เป็นการแจ้งเตือนอย่างเดียว ไม่ทำให้สแกนล้มเหลว ไม่นับรวมกับจำนวนช่องโหว่ และไม่ส่งเข้า DefectDojo
- ไฟล์ใน **Ignore paths** ของการสแกนจะไม่ถูกแจ้งเตือน
- โปรเจกต์ที่เป็น library และตั้งใจไม่ commit lockfile จะเห็นคำเตือนนี้ด้วย ข้ามได้ถ้าตั้งใจ
- ผลสแกนเก่าที่ยังไม่เคยตรวจจะไม่มีการ์ดนี้ ให้สแกนใหม่

---

## 12. งานของ Admin

### จัดการผู้ใช้

การ์ด **ผู้ใช้ในระบบ** ในหน้า `/settings`

- **เพิ่มผู้ใช้:** กรอกอีเมลและรหัสผ่านแรก บัญชีใหม่เป็น Member
- **รีเซ็ตรหัสผ่าน:** กด **รีเซ็ตรหัสผ่าน** ที่ผู้ใช้ แล้วส่งรหัสใหม่ให้เจ้าตัวทางช่องทางที่ปลอดภัย เครื่องที่เข้าสู่ระบบค้างไว้จะหลุดทันที ส่วนรหัสผ่านของตัวเองใช้ **เปลี่ยนรหัสผ่าน**
- **ลบบัญชี:** กู้คืนไม่ได้ กลุ่มโปรเจกต์ของผู้ใช้จะหาย แต่โปรเจกต์และประวัติสแกนยังอยู่ ถ้าโปรเจกต์ไม่เหลือเจ้าของ ให้ตั้งเจ้าของใหม่ในการ์ด **สมาชิก** Credential ของผู้ใช้จะไม่มีเจ้าของและเห็นเฉพาะ Admin ส่วนตารางเวลาที่เขารับผิดชอบจะหยุด
- **Admin ลืมรหัสผ่านและไม่มี Admin คนอื่น:** ผู้ดูแลเซิร์ฟเวอร์ตั้งใหม่ได้ด้วยคำสั่งในคู่มือติดตั้ง (`docs/DEPLOYMENT.md`)

### จำนวนสแกนพร้อมกัน

ช่อง **Max Concurrent** กำหนดจำนวนสแกนที่รันพร้อมกันทั้งระบบ มีผลภายในราว 10 วินาทีโดยไม่ต้องรีสตาร์ทและไม่หยุดสแกนที่กำลังรัน ยกเว้นตอนคิวเต็ม การเพิ่มค่าจะมีผลเมื่อมีสแกนจบหนึ่งงาน ค่าสูงสุดคือ `WORKER_CONCURRENCY` ของเครื่อง ซึ่งหน้าเว็บแสดงไว้ ถ้าตั้งสูงกว่านั้นระบบใช้ค่าของเครื่อง ถ้าเว้นว่างจะใช้ค่าของเครื่องเช่นกัน

### เขตเวลาเริ่มต้น

ช่อง **เขตเวลาเริ่มต้นของการตั้งเวลาสแกน** ใช้กับตารางที่สร้างใหม่เท่านั้น ตารางเดิมใช้เขตเวลาที่เลือกไว้

### Egress Allowlist

- ในส่วน **Security Policy & Execution Limits** → **Egress Allowlist** สามารถระบุโดเมนภายนอกที่อนุญาตให้ Job Container ออกไปเชื่อมต่อได้ (บรรทัดละ 1 โดเมน เช่น `.semgrep.dev`, `mirror.gcr.io`, `registry.npmjs.org`)
- Image Allowlist และ Egress Allowlist ใส่ได้สูงสุดอย่างละ 1,000 รายการ รายการละไม่เกิน 512 ตัวอักษร
- เมื่อกดบันทึก ระบบจะตรวจสอบรูปแบบโดเมน (ปฏิเสธ IP Address, CIDR, `localhost` และ Wildcard `*`) แล้วซิงก์ไปยัง `egress-proxy` (Squid) อัตโนมัติภายในประมาณ **3–5 วินาที** โดยไม่ต้อง restart container
- หากเว้นว่างไว้ ระบบจะใช้รายการโดเมนเริ่มต้นสำรองของเครื่องมือสแกน (`.semgrep.dev`, `.aquasecurity.github.io`, `ghcr.io`, `pkg-containers.githubusercontent.com`, `mirror.gcr.io`, `registry.npmjs.org`)

### ค่าเริ่มต้นของระบบใหม่

- เมื่อเปิดใช้งาน SentinelCI ครั้งแรกบนฐานข้อมูลว่าง ระบบจะสร้าง **Security Policy เริ่มต้น** และ **Default Pipeline Template** (`/default/default-security-pipeline.yml` ครอบคลุม Semgrep SAST, Trivy SCA, Gitleaks Secrets, SonarQube Scan และรายงาน HTML) ให้อัตโนมัติ โดยจะไม่เขียนทับค่าที่ Admin แก้ไขหรือ Template ที่ลบไปแล้วในภายหลัง
- **Image Allowlist เริ่มต้น:** `returntocorp/semgrep:*`, `aquasec/trivy:*`, `zricethezav/gitleaks:*`, `sonarsource/sonar-scanner-cli:*`, `python:3.12-alpine`
- **Egress Allowlist เริ่มต้น:** `.semgrep.dev`, `mirror.gcr.io`

---

## 13. ตารางสิทธิ์

สิทธิ์ในโปรเจกต์มาจากบทบาทของสมาชิก Admin ทำได้เท่าเจ้าของในทุกโปรเจกต์ คนที่ไม่ได้เป็นสมาชิกจะไม่เห็นโปรเจกต์เลย

| การทำงาน | ผู้ชม | ผู้แก้ไข | เจ้าของ | Admin |
|---|---|---|---|---|
| ดูผลสแกน Log และผลเทียบ ดาวน์โหลดรายงาน | ✓ | ✓ | ✓ | ✓ |
| ดูตารางเวลาและช่องทางแจ้งเตือน | ✓ | ✓ | ✓ | ✓ |
| สั่ง ยกเลิก และสแกนซ้ำ ส่งผลเข้า DefectDojo ซ้ำ | – | ✓ | ✓ | ✓ |
| แก้ค่าเริ่มต้นของโปรเจกต์และเลือก Secret | – | ✓ | ✓ | ✓ |
| เพิ่ม แก้ เปิด ปิด ลบตารางเวลา | – | ✓ | ✓ | ✓ |
| เพิ่ม แก้ ทดสอบ ลบช่องทางแจ้งเตือน | – | – | ✓ | ✓ |
| จัดการสมาชิก เปลี่ยน URL ลบโปรเจกต์ | – | – | ✓ | ✓ |

| การทำงานระดับระบบ | Member | Admin |
|---|---|---|
| สร้างโปรเจกต์ | ✓ | ✓ |
| ใช้และแก้ Credential | เฉพาะของตัวเอง | ทั้งหมด |
| ดูและตรวจ Template | ✓ | ✓ |
| สร้าง แก้ ลบ Sync Template | – | ✓ |
| แชร์ Scanner Secret | – | ✓ |
| จัดการผู้ใช้ รีเซ็ตรหัสผ่าน | – | ✓ |
| ตั้งนโยบาย Max Concurrent เขตเวลา DefectDojo | – | ✓ |

---

## 14. ปัญหาที่พบบ่อย

| สถานะ / อาการ | สาเหตุที่เป็นไปได้ | วิธีแก้ไข |
|---|---|---|
| **REJECTED (Policy Violation)** | Docker Image ใน Template ไม่อยู่ใน Image Allowlist หรือใช้ `docker:dind` | เปลี่ยนไปใช้ Image ที่อนุมัติแล้ว หรือแจ้ง Admin เพิ่ม Image ในหน้า `/settings` |
| **Clone ล้มเหลว** | URL ผิด, Branch ไม่มีอยู่จริง หรือ Private Repo ไม่ได้เลือก Credential | ตรวจสอบ URL/Branch และเลือก Git Credential ให้ถูกต้อง |
| **Clone ล้มเหลวด้วย `Filename too long`** | มีไฟล์ใน Repo ที่ชื่อยาวเกิน 255 ไบต์ (ชื่อภาษาไทยยาว ๆ จาก Windows) | เพิ่มไฟล์/โฟลเดอร์นั้นในช่อง **Ignore paths** ของหน้า New Scan หรือของโปรเจกต์ (ไฟล์ที่ข้ามจะไม่ถูกสแกน) หรือให้เจ้าของ Repo ตั้งชื่อไฟล์ให้สั้นลง |
| **สแกนขึ้น `failed` พร้อมข้อความ `Scan interrupted by worker restart`** | Worker ถูก restart ระหว่างที่สแกนกำลังรัน (เช่น อัปเดตหรือ rebuild ระบบ) ระบบ **จะไม่รันสแกนนั้นซ้ำให้เอง** เพื่อไม่ให้สแกนที่ถูกรายงานว่าล้มเหลวกลับมารันเองโดยผู้ใช้ไม่ทราบ | สร้างสแกนใหม่ที่หน้า New Scan ควรรอให้สแกนที่กำลังรันจบก่อน restart ระบบ |
| **ไม่มีปุ่มสแกนในโปรเจกต์** | คุณเป็นผู้ชมของโปรเจกต์นั้น | ขอให้เจ้าของเปลี่ยนบทบาทเป็นผู้แก้ไข |
| **มีแถบเตือนว่า YAML Override มาจากผู้ใช้อื่น** | กด **สแกนอีกครั้ง** จากสแกนที่คนอื่นเขียน YAML ไว้ | อ่านคำสั่งใน YAML ก่อนกดสแกน เพราะจะรันด้วย Secret ของคุณ |
| **Job ขึ้น TIMED_OUT** | งานสแกนใช้เวลานานเกินกำหนด Timeout | ลดขอบเขตการสแกน หรือแจ้ง Admin ปรับเพดาน Timeout ใน `/settings` |
| **ไม่พบ Findings ใน Report Summary** | Job ไม่ได้ประกาศ `artifacts.paths` หรือรูปแบบไฟล์ไม่ใช่ SARIF/JSON มาตรฐาน | ตรวจสอบ `artifacts.paths` ใน `.gitlab-ci.yml` ให้ชี้ไปที่ไฟล์ผลลัพธ์ (เช่น `semgrep.sarif`) |
| **ตารางเวลาขึ้นว่าระบบหยุด** | สิทธิ์ Credential Template หรือ URL เปลี่ยนไปจากตอนตั้ง | อ่านเหตุผลบนการ์ด กด **แก้ไข** แล้วกด **บันทึก** |
| **ตารางเวลาเปิดอยู่แต่ไม่มีสแกนใหม่** | สแกนรอบก่อนยังไม่จบ หรือเขตเวลาไม่ตรงที่คิด | ดูเวลา **ครั้งถัดไป** และสแกนล่าสุดบนการ์ด |
| **ไม่ได้รับการแจ้งเตือน** | ไม่ได้เลือกเหตุการณ์นั้น ปลายทางไม่รับ หรือเป็นสแกนแรกของ branch | ดูผลส่งล่าสุดบนการ์ด แล้วกด **ทดสอบ** |
| **บันทึก Webhook ไม่ได้** | URL ไม่ใช่ `https` หรืออยู่ในเครือข่ายภายใน | ใช้ URL สาธารณะ หรือขอผู้ดูแลเซิร์ฟเวอร์เพิ่ม host ใน `NOTIFY_INTERNAL_HOSTS` |
| **สแกนค้างที่ `queued` นาน** | มีสแกนอื่นครบจำนวน Max Concurrent | รอคิว หรือให้ Admin ปรับ **Max Concurrent** |
