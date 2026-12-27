// Every authenticated account may list product types (an account without membership gets an
// empty list). /users/ is limited to superusers, so it rejects the least-privilege accounts we
// recommend for syncing.
export const DEFECTDOJO_CHECK_PATH = '/api/v2/product_types/?limit=1';

/** Turns DefectDojo's answer into a result for the user. The response body is never echoed. */
export function describeDefectDojoCheck(
  status: number,
  body: string,
): { ok: boolean; message: string } {
  if (status >= 200 && status < 300) {
    return { ok: true, message: `เชื่อมต่อ DefectDojo สำเร็จ Token ใช้ได้ (HTTP ${status})` };
  }

  // DefectDojo answers 403 both for a bad token and for missing permission.
  const rejected =
    status === 401 ||
    (status === 403 &&
      /invalid token|credentials were not provided|inactive or deleted/i.test(body));
  if (rejected) {
    return {
      ok: false,
      message: `Token ไม่ถูกต้อง หมดอายุ หรือบัญชีถูกปิด (HTTP ${status}) กรุณาตรวจสอบ API Token ใน DefectDojo`,
    };
  }
  if (status === 403 && /do not have permission/i.test(body)) {
    return {
      ok: false,
      message:
        'Token ถูกต้อง แต่บัญชีนี้ไม่มีสิทธิ์อ่าน Product Type (HTTP 403) กรุณาตรวจสอบสิทธิ์ของบัญชีใน DefectDojo',
    };
  }
  if (status === 404) {
    return {
      ok: false,
      message: 'ไม่พบ API ของ DefectDojo ที่ URL นี้ (HTTP 404) กรุณาตรวจสอบ API URL',
    };
  }
  return { ok: false, message: `DefectDojo ตอบกลับสถานะ HTTP ${status}` };
}
