// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilator_checkpoint.h"
#include <fstream>
#include <limits>
#include <string>

namespace wave_workbench {
// Declare the input file in stimulusFiles so Workbench can verify its contents.
class CheckpointInputFile {
 public:
  explicit CheckpointInputFile(const std::string& filename)
      : stream_(filename, std::ios::binary) {
    stream_.seekg(0, std::ios::end);
    const auto end = stream_.tellg();
    if (end < 0) throw std::runtime_error("Cannot open checkpoint input file: " + filename);
    size_ = static_cast<std::uint64_t>(end);
    seek(0);
  }

  int readByte() {
    const int byte = stream_.get();
    if (byte != std::char_traits<char>::eof()) {
      if (position_ == size_) throw std::runtime_error("Checkpoint input file size changed.");
      ++position_;
      return byte;
    }
    if (stream_.bad() || !stream_.eof() || position_ != size_)
      throw std::runtime_error("Checkpoint input file read failed.");
    return -1;
  }

  std::uint64_t position() const { return position_; }

  friend VerilatedSerialize& operator<<(VerilatedSerialize& save,
                                       const CheckpointInputFile& file) {
    return save << file.position_;
  }

  friend VerilatedDeserialize& operator>>(VerilatedDeserialize& restore,
                                         CheckpointInputFile& file) {
    std::uint64_t position;
    restore >> position;
    file.seek(position);
    return restore;
  }

 private:
  void seek(std::uint64_t position) {
    if (position > size_ || position > static_cast<std::uint64_t>(std::numeric_limits<std::streamoff>::max()))
      throw std::runtime_error("Checkpoint input position is outside the file.");
    stream_.clear();
    stream_.seekg(static_cast<std::streamoff>(position));
    if (!stream_) throw std::runtime_error("Cannot seek to checkpoint input position.");
    position_ = position;
  }

  std::ifstream stream_;
  std::uint64_t size_ = 0;
  std::uint64_t position_ = 0;
};
} // namespace wave_workbench
