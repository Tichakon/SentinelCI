# Issue 022: ปรับปรุงหน้า Templates Manager (`/templates`) — เพิ่มการลบและยกระดับ UX

- **ขนาดงาน:** M (คาดว่าเสร็จภายใน 1–2 sessions + รอผู้ใช้เลือก mockup และตรวจรับ)
- **สิ่งที่อาจทำให้งานยืด:** รอผู้ใช้เลือก mockup layout ของหน้า `/templates` และขอบเขตฟีเจอร์เสริมที่ต้องการนำเข้า (เช่น พฤติกรรมตอนลบ Git Source ว่าจะลบ template ที่ sync มาด้วยหรือไม่)
- **ไม่ต้องแก้ DB Schema:** `templates.sourceId` และ `scans.templateId` ตั้ง `onDelete: 'set null'` ไว้แล้วใน `packages/db/src/schema.ts`

---

## ปัญหาที่พบในหน้า `/templates` ปัจจุบัน

1. **ลบไม่ได้เลยทั้ง Template และ Git Template Source**
   - `apps/api/src/routes/templates.ts` ยังไม่มี `DELETE /api/templates/:id` และ `DELETE /api/template-sources/:id`
   - หน้า `apps/web/src/app/templates/page.tsx` ไม่มีปุ่มลบ ทำให้สร้างผิดหรือทดสอบแล้วค้างอยู่ในระบบตลอด
2. **เสี่ยงข้อมูลหายโดยไม่รู้ตัว**
   - แก้ไข Template ที่ sync มาจาก Git (`sourceId !== null`) ได้โดยไม่มีคำเตือน ทั้งที่เมื่อกด **Sync Now** รอบถัดไป ระบบจะลบและเขียนทับทั้งหมด
   - เปลี่ยนไปเลือก Template อื่นหรือกด `+ New Custom` ระหว่างที่ยังไม่ได้บันทึก (dirty state) แล้วโค้ดที่แก้ไว้หายทันทีโดยไม่ถามยืนยัน
3. **จัดการยากเมื่อมี Template หลายไฟล์**
   - ไม่มีช่องค้นหา (Search) หรือตัวกรอง (All / Custom / Git)
   - ไม่มีปุ่ม **Duplicate / Fork as Custom** สำหรับนำ template เดิม (โดยเฉพาะที่ sync จาก Git) มาแตกเป็น custom template
   - แก้ไข Git Source เดิมไม่ได้ (เช่น เปลี่ยน branch หรือ credential)
4. **พื้นที่และข้อมูลช่วยตัดสินใจยังไม่คุ้ม**
   - กล่อง **Git Template Sources** กินพื้นที่ด้านบนตลอดเวลา (ยังพับเก็บไม่ได้)
   - ผล `liveValidation` คืน `stages` และ `jobs` (ชื่อ job, stage, image) มาแล้ว แต่ UI แสดงแค่ป้าย `Live check: Valid` ไม่ได้สรุปภาพรวม Pipeline ให้เห็น
   - ไม่มีปุ่มทางลัด **Use in New Scan** เพื่อนำ template ที่เลือกไปเปิดหน้า `/scans/new` ทันที

---

## แนวทางและขอบเขตที่เสนอ

### 1. Backend API (`apps/api/src/routes/templates.ts`)
- เพิ่ม `DELETE /api/templates/:id` — ลบ template (คืน 204 หรือ `{ deleted: true }`; `scans.templateId` จะถูก set null อัตโนมัติ)
- เพิ่ม `DELETE /api/template-sources/:id` — ลบ Git template source (รองรับ query `?deleteTemplates=true|false` หรือถามยืนยันพฤติกรรมที่ชัดเจนก่อน implement)
- เพิ่ม `PUT /api/template-sources/:id` — แก้ไข `name`, `gitUrl`, `branch`, `credentialId` ของ source เดิมได้
- เขียน Unit Tests ครอบคลุม route ใหม่

### 2. Frontend UI (`apps/web/src/app/templates/page.tsx` + `apps/web/src/lib/api.ts`)
*(ต้องสร้าง mockup 2–3 แบบให้ผู้ใช้เลือกก่อน implement และออกแบบ responsive รองรับ ~375px)*
- **Delete พร้อม Confirmation Modal/Dialog:** ลบได้ทั้ง Template (ใน tree หรือแถบหัว editor) และ Git Template Source
- **Search & Filter:** ช่องค้นหาชื่อ/โฟลเดอร์ + ตัวกรอง `All` / `Custom` / `Git`
- **Duplicate / Fork as Custom:** ก๊อปปี้ template ปัจจุบันเป็น custom template ใหม่ทันที
- **Git-synced Warning Banner:** แจ้งเตือนชัดเจนเมื่อเปิด template ที่มาจาก Git ว่าการแก้ไขจะถูกทับเมื่อ Sync รอบหน้า พร้อมปุ่มลัด **Fork as Custom**
- **Unsaved Changes Guard:** แสดงสถานะ `Unsaved changes` และถามยืนยันก่อนสลับ template หรือสร้างใหม่
- **Pipeline Summary Bar:** แสดงสรุป `Stages` และ `Jobs` (ชื่อ job + image) จากผล `liveValidation` แบบอ่านง่าย
- **Quick Action — Use in New Scan:** ปุ่มส่งต่อไป `/scans/new?templateId=<id>` (และให้ `/scans/new` อ่าน query param นี้มา pre-select template ให้อัตโนมัติ)
- **Collapsible Git Sources Panel:** พับ/กางกล่อง Git Template Sources ได้ พร้อมปุ่ม Edit / Sync / Delete บนแต่ละ source

### 3. เอกสารคู่มือ
- อัปเดต `apps/web/content/USER_GUIDE.md` ในส่วนการใช้งานหน้า Templates Manager ให้ตรงกับฟีเจอร์ใหม่

---

## คำถามเปิดสำหรับตอนเริ่มทำ
1. เมื่อลบ **Git Template Source** ต้องการให้ลบ template ที่ sync มาจาก source นั้นทิ้งไปด้วย หรือเก็บไว้เป็น custom template (หรือให้ติ๊กเลือกใน dialog ยืนยัน)?
2. ต้องการปรับปรุงอะไรเพิ่มเติมอีกหรือไม่ เช่น Import/Export ไฟล์ `.yml` จากเครื่อง หรือจัดกลุ่ม/เปลี่ยนชื่อโฟลเดอร์แบบ bulk?
