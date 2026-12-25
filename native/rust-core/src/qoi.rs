/// Fast pure-Rust QOI encoder for BGRA framebuffers (outputs standard RGBA QOI stream).
pub fn encode_bgra(bgra: &[u8], stride: usize, width: usize, height: usize) -> Vec<u8> {
    if width == 0 || height == 0 || stride < width * 4 || bgra.len() < stride * height {
        return Vec::new();
    }

    let mut out = Vec::with_capacity((width * height) / 4 + 32);
    // QOI 14-byte header
    out.extend_from_slice(b"qoif");
    out.extend_from_slice(&(width as u32).to_be_bytes());
    out.extend_from_slice(&(height as u32).to_be_bytes());
    out.push(4); // RGBA
    out.push(1); // sRGB linear alpha

    let mut index = [[0u8; 4]; 64];
    let mut pr: u8 = 0;
    let mut pg: u8 = 0;
    let mut pb: u8 = 0;
    let mut pa: u8 = 255;
    let mut run: u8 = 0;

    let last_y = height - 1;
    let last_x = width - 1;

    for y in 0..height {
        let row = &bgra[y * stride..y * stride + width * 4];
        for x in 0..width {
            let p = x * 4;
            let b = row[p];
            let g = row[p + 1];
            let r = row[p + 2];
            let a = 255u8; // Desktop framebuffer is opaque

            if r == pr && g == pg && b == pb && a == pa {
                run += 1;
                if run == 62 || (y == last_y && x == last_x) {
                    out.push(0xC0 | (run - 1));
                    run = 0;
                }
            } else {
                if run > 0 {
                    out.push(0xC0 | (run - 1));
                    run = 0;
                }

                let idx = ((r as usize * 3 + g as usize * 5 + b as usize * 7 + a as usize * 11) & 63) as usize;
                if index[idx] == [r, g, b, a] {
                    out.push(idx as u8);
                } else {
                    index[idx] = [r, g, b, a];
                    let vr = r.wrapping_sub(pr) as i8;
                    let vg = g.wrapping_sub(pg) as i8;
                    let vb = b.wrapping_sub(pb) as i8;

                    if vr >= -2 && vr <= 1 && vg >= -2 && vg <= 1 && vb >= -2 && vb <= 1 {
                        out.push(0x40 | (((vr + 2) as u8) << 4) | (((vg + 2) as u8) << 2) | ((vb + 2) as u8));
                    } else {
                        let vg_r = vr.wrapping_sub(vg);
                        let vg_b = vb.wrapping_sub(vg);
                        if vg >= -32 && vg <= 31 && vg_r >= -8 && vg_r <= 7 && vg_b >= -8 && vg_b <= 7 {
                            out.push(0x80 | ((vg + 32) as u8));
                            out.push((((vg_r + 8) as u8) << 4) | ((vg_b + 8) as u8));
                        } else {
                            out.push(0xFE);
                            out.push(r);
                            out.push(g);
                            out.push(b);
                        }
                    }
                }
                pr = r;
                pg = g;
                pb = b;
                pa = a;
            }
        }
    }

    out.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 1]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn test_qoi_desktop_speed() {
        let w = 1920usize;
        let h = 1080usize;
        let mut bgra = vec![245u8; w * h * 4];
        // Simulate dark text lines
        for y in (100..900).step_by(24) {
            for x in 100..700 {
                let off = (y * w + x) * 4;
                bgra[off] = 30;
                bgra[off + 1] = 30;
                bgra[off + 2] = 30;
            }
        }
        let t0 = std::time::Instant::now();
        let encoded = encode_bgra(&bgra, w * 4, w, h);
        println!("QOI 1080p encoded {} bytes in {:?}", encoded.len(), t0.elapsed());
        assert!(encoded.len() > 22 && encoded.len() < 300_000);
    }
}
