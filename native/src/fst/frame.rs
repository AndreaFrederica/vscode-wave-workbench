// SPDX-License-Identifier: MPL-2.0

// fst-reader skips the first snapshot if *any* signal changes at its tick.
// Icarus can store parameters solely in that snapshot. Keep those values
// separate from transitions so that querying a range never invents an edge.
use flate2::read::{GzDecoder, ZlibDecoder};
use fst_reader::FstVarType;
use std::{
    collections::HashMap,
    io::{self, BufRead, Read},
};

#[derive(Default)]
pub(super) struct Parameters {
    bytes: u64,
    handles: usize,
    entries: Vec<(usize, u64, usize, bool)>,
}

fn word(input: &mut impl Read) -> io::Result<u64> {
    let mut bytes = [0; 8];
    input.read_exact(&mut bytes)?;
    Ok(u64::from_be_bytes(bytes))
}

fn byte(input: &mut impl Read) -> io::Result<u8> {
    let mut bytes = [0];
    input.read_exact(&mut bytes)?;
    Ok(bytes[0])
}

fn varint(input: &mut impl Read) -> io::Result<u64> {
    let mut value = 0;
    for shift in (0..64).step_by(7) {
        let part = byte(input)?;
        if shift == 63 && part > 1 {
            break;
        }
        value |= u64::from(part & 127) << shift;
        if part < 128 {
            return Ok(value);
        }
    }
    Err(io::ErrorKind::InvalidData.into())
}

fn skip(input: &mut impl Read, count: u64) -> io::Result<()> {
    if io::copy(&mut input.take(count), &mut io::sink())? != count {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    Ok(())
}

impl Parameters {
    pub(super) fn declare(&mut self, tpe: FstVarType, length: u32) {
        let width = match tpe {
            FstVarType::GenericString => 0,
            FstVarType::Port => u64::from(length) * 3 + 2,
            tpe if tpe.is_real() => 8,
            _ => u64::from(length),
        };
        if matches!(tpe, FstVarType::Parameter | FstVarType::RealParameter)
            && (1..=65536).contains(&width)
        {
            self.entries
                .push((self.handles, self.bytes, width as usize, tpe.is_real()));
        }
        self.bytes += width;
        self.handles += 1;
    }

    pub(super) fn read(&self, mut input: impl BufRead) -> io::Result<HashMap<String, String>> {
        if self.entries.is_empty() {
            return Ok(HashMap::new());
        }
        if input.fill_buf()?.first() == Some(&254) {
            skip(&mut input, 17)?;
            return self.first_block(GzDecoder::new(input));
        }
        self.first_block(input)
    }

    fn first_block(&self, mut input: impl Read) -> io::Result<HashMap<String, String>> {
        let mut little_endian = true;
        loop {
            let tag = byte(&mut input)?;
            let size = word(&mut input)?
                .checked_sub(8)
                .ok_or(io::ErrorKind::InvalidData)?;
            let mut block = (&mut input).take(size);
            match tag {
                0 => {
                    skip(&mut block, 16)?;
                    little_endian = word(&mut block)? == std::f64::consts::E.to_bits().swap_bytes();
                }
                1 | 5 | 8 => {
                    skip(&mut block, 24)?;
                    let length = varint(&mut block)?;
                    let compressed = varint(&mut block)?;
                    let count = varint(&mut block)?;
                    if length != self.bytes
                        || count != self.handles as u64
                        || compressed > block.limit()
                    {
                        return Err(io::ErrorKind::InvalidData.into());
                    }
                    let data = block.take(compressed);
                    return if compressed == length {
                        self.extract(data, little_endian)
                    } else {
                        self.extract(ZlibDecoder::new(data), little_endian)
                    };
                }
                _ => {}
            }
            let remaining = block.limit();
            skip(&mut block, remaining)?;
        }
    }

    fn extract(
        &self,
        mut data: impl Read,
        little_endian: bool,
    ) -> io::Result<HashMap<String, String>> {
        let mut result = HashMap::new();
        let mut cursor = 0;
        let mut budget = 32 * 1024 * 1024usize;
        for &(handle, offset, width, real) in &self.entries {
            // Account for both the value and the string key/hash table entry.
            budget = budget.checked_sub(width + 96).ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "parameter snapshot exceeds 32 MiB",
                )
            })?;
            skip(&mut data, offset - cursor)?;
            let value = if real {
                let bits = word(&mut data)?;
                let value = f64::from_bits(if little_endian {
                    bits.swap_bytes()
                } else {
                    bits
                });
                format!("{value:e}")
            } else {
                let mut bits = vec![0; width];
                data.read_exact(&mut bits)?;
                super::bit_string(&bits)
            };
            result.insert(handle.to_string(), value);
            cursor = offset + width as u64;
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::ZlibEncoder, Compression};
    use std::io::Write;

    fn block(tag: u8, body: &[u8]) -> Vec<u8> {
        let mut bytes = vec![tag];
        bytes.extend((8 + body.len() as u64).to_be_bytes());
        bytes.extend(body);
        bytes
    }

    #[test]
    fn mixed_parameter_snapshot_uses_handle_offsets_and_file_byte_order() {
        let mut parameters = Parameters::default();
        parameters.declare(FstVarType::Wire, 2);
        parameters.declare(FstVarType::Parameter, 4);
        parameters.declare(FstVarType::RealParameter, 1);
        for compressed in [false, true] {
            let mut header = vec![0; 16];
            let mut data = b"101ZX0".to_vec();
            if compressed {
                header.extend(std::f64::consts::E.to_le_bytes());
                data.extend(2.5f64.to_le_bytes());
                let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
                encoder.write_all(&data).unwrap();
                data = encoder.finish().unwrap();
            } else {
                header.extend(std::f64::consts::E.to_be_bytes());
                data.extend(2.5f64.to_be_bytes());
            }
            let mut body = vec![0; 24];
            body.extend([14, data.len() as u8, 3]);
            body.extend(data);
            let mut file = block(0, &header);
            file.extend(block(8, &body));
            let held = parameters.read(file.as_slice()).unwrap();
            assert_eq!(held.len(), 2);
            assert_eq!(held["1"], "1zx0");
            assert_eq!(held["2"], "2.5e0");
            assert!(parameters.read(&file[..file.len() - 6]).is_err());
        }
    }

    #[test]
    fn reject_mismatched_snapshot_geometry_and_overlong_lengths() {
        let mut parameters = Parameters::default();
        parameters.declare(FstVarType::Parameter, 1);
        for invalid in [
            vec![1, 1, 2, b'1'],
            vec![2, 2, 1, b'1', b'0'],
            vec![255; 10],
        ] {
            let mut body = vec![0; 24];
            body.extend(invalid);
            let file = block(1, &body);
            assert_eq!(
                parameters.read(file.as_slice()).unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }
}
