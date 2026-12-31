// Generate the macOS app icon from the same ridgeline as the start page.
// Run with: rustc scripts/icon.rs -O -o target/icon && target/icon
use std::fs;
#[link(name = "z")]
extern "C" {
    fn compress(dest: *mut u8, dest_len: *mut usize, data: *const u8, len: usize) -> i32;
    fn crc32(crc: usize, buf: *const u8, len: u32) -> usize;
}

fn inside(x: f64, y: f64, path: &[(f64, f64)]) -> bool {
    let mut odd = false;
    let mut last = path.last().unwrap();
    for pt in path {
        let &(a, b) = last;
        let &(c, d) = pt;
        if (b > y) != (d > y) && x < (c - a) * (y - b) / (d - b) + a {
            odd = !odd;
        }
        last = pt;
    }
    odd
}

fn pixel(x: f64, y: f64) -> [u8; 4] {
    let corner = (x.abs() - 27.).max(0.).hypot((y.abs() - 27.).max(0.));
    let border = (x.abs() - 27.).max(y.abs() - 27.).max(corner);
    if border > 14.8 {
        return [0; 4];
    }
    let light = (1. - (x + 17.).hypot(y + 35.) / 90.).max(0.);
    let rim = if border > 14. { 21. } else { 0. };
    let background = [
        10. + light * 16. + rim,
        17. + light * 34. + rim,
        25. + light * 34. + rim,
        255.,
    ];
    let (u, v) = (x / 0.84 + 36., y / 0.84 + 26.);
    if inside(
        u,
        v,
        &[
            (1., 49.),
            (28.7, 3.4),
            (29.5, 2.5),
            (30.7, 2.),
            (31.8, 2.5),
            (32.7, 3.4),
            (42.5, 19.4),
            (37.7, 27.4),
            (30.6, 15.8),
            (10.6, 49.),
        ],
    ) || inside(u, v, &[(18., 49.), (32., 26.), (36.8, 34.), (27.5, 49.)])
        || inside(
            u,
            v,
            &[
                (34.6, 49.),
                (51., 21.7),
                (52., 20.5),
                (53., 20.),
                (54., 20.5),
                (55., 21.7),
                (71.7, 49.),
                (62., 49.),
                (53., 34.1),
                (44.2, 49.),
            ],
        )
    {
        [
            105. + 60. * light,
            219. + 32. * light,
            197. + 31. * light,
            255.,
        ]
        .map(|k| k as u8)
    } else {
        background.map(|k| k as u8)
    }
}

fn chunk(bytes: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    bytes.extend((data.len() as u32).to_be_bytes());
    let start = bytes.len();
    bytes.extend(tag);
    bytes.extend(data);
    let buf = &bytes[start..];
    let crc = unsafe { crc32(0, buf.as_ptr(), buf.len() as u32) } as u32;
    bytes.extend(crc.to_be_bytes());
}

fn png(n: u32) -> Vec<u8> {
    let mut raw = vec![];
    let samples = if n < 128 { 8 } else { 3 };
    let coord =
        |i: u32, d: u32| ((i * samples + d) as f64 + 0.5) * 100. / (n * samples) as f64 - 50.;
    for y in 0..n {
        raw.push(0);
        for x in 0..n {
            let mut sum = [0u32; 4];
            for dy in 0..samples {
                for dx in 0..samples {
                    let c = pixel(coord(x, dx), coord(y, dy));
                    for i in 0..4 {
                        sum[i] += c[i] as u32;
                    }
                }
            }
            raw.extend(sum.map(|channel| (channel / samples.pow(2)) as u8));
        }
    }
    let mut bytes = b"\x89PNG\r\n\x1a\n".to_vec();
    let header = [&n.to_be_bytes()[..], &n.to_be_bytes(), &[8, 6, 0, 0, 0]].concat();
    chunk(&mut bytes, b"IHDR", &header);
    let mut size = raw.len() * 2;
    let mut z = vec![0; size];
    assert_eq!(
        unsafe { compress(z.as_mut_ptr(), &mut size, raw.as_ptr(), raw.len()) },
        0
    );
    chunk(&mut bytes, b"IDAT", &z[..size]);
    chunk(&mut bytes, b"IEND", &[]);
    bytes
}

fn main() {
    let mut icns = b"icns\0\0\0\0".to_vec();
    for (tag, n) in [
        ("icp4", 16),
        ("icp5", 32),
        ("icp6", 64),
        ("ic07", 128),
        ("ic08", 256),
        ("ic09", 512),
        ("ic10", 1024),
        ("ic11", 32),
        ("ic12", 64),
        ("ic13", 256),
        ("ic14", 512),
    ] {
        let data = png(n);
        if n == 256 {
            fs::write("target/icon.png", &data).unwrap();
        }
        icns.extend(tag.as_bytes());
        icns.extend((data.len() as u32 + 8).to_be_bytes());
        icns.extend(data);
    }
    let size = icns.len() as u32;
    icns[4..8].copy_from_slice(&size.to_be_bytes());
    fs::write("ui/Cairn.icns", icns).unwrap();
}
