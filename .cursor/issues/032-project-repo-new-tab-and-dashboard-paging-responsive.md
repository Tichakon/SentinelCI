# 032 — ลิงก์เปิด Repo แท็บใหม่ในหน้า Projects + Paging และแก้ปุ่ม View Details บรรทัดตกใน Security Dashboard

- **สถานะ:** เปิด (Open)
- **ขนาด:** S (เสร็จภายใน 1 session + รอตรวจรับ)
- **สิ่งที่อาจทำให้ยืด:** หากเลือกทำ Server-side Pagination (`GET /api/scans?page=&limit=`) ต้องเพิ่ม unit test ฝั่ง API และตรวจว่า `Active (Queued / Running)` บนการ์ดสรุปยังคงนับครบทุกหน้า (ไม่นับเฉพาะหน้าที่แสดง)

---

## ปัญหา / ความต้องการ

ผู้ใช้แจ้งความต้องการและปัญหา UX 3 จุดในหน้า `/projects`, `/projects/[id]` และ `/` (Security Dashboard):

1. **เปิด Repository ในแท็บใหม่จากหน้า Project**
   - ปัจจุบันในหน้า `/projects` และ `/projects/[id]` แสดง `project.repoUrl` เป็นข้อความธรรมดา ต้องก๊อป URL ไปวางเองหากต้องการเปิดดู repo ต้นทาง
   - ต้องการปุ่มหรือลิงก์เปิด repo นั้นในแท็บใหม่ (`target="_blank" rel="noopener noreferrer"`) ได้ทันที
2. **Paging ในหน้า Security Dashboard (`/`)**
   - ปัจจุบันตาราง **Recent Scans** แสดงผลสแกนทั้งหมดรวดเดียว ไม่มีตัวแบ่งหน้า ทำให้หน้ายาวเมื่อมีประวัติการสแกนเยอะ
   - ต้องการระบบแบ่งหน้า (Pagination) พร้อมตัวบอกหน้า/จำนวนรายการ
3. **ปุ่ม `View Details` ไม่ Responsive / บรรทัดตก**
   - ในหน้า `/` (`apps/web/src/app/page.tsx` บรรทัด 240–245) ลิงก์ `View Details` ใช้ `<Link>` ที่เป็น `display: inline` และไม่มี `whitespace-nowrap` ทำให้เมื่อย่อ/ขยายจอข้อความตกเป็น 2 บรรทัดและกรอบปุ่มเพี้ยน
   - ควรตรวจปุ่มลักษณะเดียวกันในหน้า `/projects/[id]` ด้วยเพื่อให้สม่ำเสมอ

---

## แนวทางที่เสนอ (Brainstorm)

### 1. ลิงก์เปิด Repo ในแท็บใหม่ (`/projects` และ `/projects/[id]`)
- สร้าง helper แปลง `repoUrl` เป็น Browser URL ที่ปลอดภัย (เช่น `toBrowsableRepoUrl(repoUrl)` พร้อม unit tests ใน `apps/web/src/lib/`):
  - รองรับ `http://` และ `https://` (ตัด `.git` ท้ายออกถ้ามี)
  - รองรับ SSH รูปแบบ `git@host:owner/repo.git` และ `ssh://git@host/owner/repo.git` แปลงเป็น `https://host/owner/repo`
  - ปฏิเสธ scheme ที่ไม่ปลอดภัย (`javascript:`, `data:`, `file:` ฯลฯ) โดยคืน `null` และไม่เรนเดอร์เป็นลิงก์
- วางลิงก์/ไอคอนเปิดแท็บใหม่ (`target="_blank" rel="noopener noreferrer"`) ใน:
  - หน้า `/projects` (ข้างชื่อหรือ URL ของแต่ละโปรเจกต์)
  - หน้า `/projects/[id]` (บริเวณ Header ข้าง `project.repoUrl` หรือปุ่ม action)

### 2. Pagination ในหน้า Security Dashboard (`/`)
- **ทางเลือก A (แนะนำ — Client-side Pagination ถ้าจำนวนรายการยังไม่เกินหลักร้อย):**
  - แบ่งหน้าใน `apps/web/src/app/page.tsx` (เช่น default 10 หรือ 20 รายการต่อหน้า พร้อมตัวเลือก `10 / 20 / 50`)
  - ข้อดี: การ์ดสรุป `Active (Queued / Running)` ยังนับจาก `scans` ทั้งหมดได้ตรงทันที ไม่ต้องแก้ API contract
- **ทางเลือก B (Server-side Pagination):**
  - เพิ่ม query `page` / `limit` ใน `GET /api/scans` พร้อมคืน `total`, `activeCount` (หรือคง default เดิมเมื่อไม่ส่ง `page`)
  - เหมาะเมื่อประวัติสแกนโตเกินหลายร้อยรายการ
- **UI Pagination:** ปุ่ม `ก่อนหน้า / ถัดไป` + เลขหน้า + ข้อความ `แสดง X–Y จาก Z รายการ` และจัด layout ให้ใช้งานได้บนจอ ~375px (`flex-wrap`, `gap-2`)

### 3. แก้ปุ่ม `View Details` บรรทัดตก
- เปลี่ยน `<Link>` ของปุ่ม `View Details` ใน `apps/web/src/app/page.tsx` (และตรวจใน `apps/web/src/app/projects/[id]/page.tsx`) ให้ใช้ `inline-flex items-center whitespace-nowrap shrink-0` และใส่ `whitespace-nowrap` ที่ `<td>` ของคอลัมน์ Action
- ตรวจ responsive ทั้ง desktop และ ~375px ในเบราว์เซอร์จริง

---

## ไฟล์ที่คาดว่าจะเกี่ยวข้อง
- `apps/web/src/lib/` (helper `toBrowsableRepoUrl` + unit test)
- `apps/web/src/app/projects/page.tsx`
- `apps/web/src/app/projects/[id]/page.tsx`
- `apps/web/src/app/page.tsx`
- `apps/web/content/USER_GUIDE.md` (อัปเดตคู่มือผู้ใช้ถ้ามีการเพิ่มความสามารถใหม่ที่เห็นชัดใน UI)

---

## เกณฑ์ตรวจรับ (Acceptance Criteria)
- [ ] หน้า `/projects` และ `/projects/[id]` มีลิงก์/ปุ่มเปิดไปยัง Git Repository ในแท็บใหม่ (`target="_blank" rel="noopener noreferrer"`) รองรับทั้ง HTTPS และ SSH URL พร้อม unit test กัน scheme อันตราย
- [ ] หน้า `/` (Security Dashboard) มี Pagination สำหรับตาราง Recent Scans เปลี่ยนหน้าและจำนวนรายการต่อหน้าได้ โดยตัวเลขบนการ์ดสรุปยังถูกต้อง
- [ ] ปุ่ม `View Details` ในหน้า `/` (และ `/projects/[id]` หากมี) ไม่ตกบรรทัดและกรอบปุ่มไม่แตกทั้งตอนย่อและขยายจอ
- [ ] ผ่าน `npm test`, `npm run typecheck`, rebuild `web` และตรวจในเบราว์เซอร์จริงทั้ง desktop และ ~375px
- [ ] อัปเดต `apps/web/content/USER_GUIDE.md` เรียบร้อย
