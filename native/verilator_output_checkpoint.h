// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilator_checkpoint.h"
#include <algorithm>
#include <array>
#include <filesystem>
#include <fstream>
#include <limits>
#include <string>

namespace wave_workbench {
namespace output_detail {
template <class Write>
bool export_command(std::string_view command, std::uint64_t tick, Write write) {
  constexpr std::string_view prefix = "export-output ";
  if (!command.starts_with(prefix)) return false;
  const std::string filename{command.substr(prefix.size())};
  std::ofstream file(filename, std::ios::binary);
  if (file) write(file);
  file.close();
  if (file) {
    std::printf("{\"outputExported\":true,\"tick\":\"%llu\"}\n",
                static_cast<unsigned long long>(tick));
  } else {
    std::puts("{\"outputError\":\"Cannot write buffered simulation output.\"}");
  }
  std::fflush(stdout);
  return true;
}
} // namespace output_detail

// Keep the output of each simulation process in its own checkpointed buffer.
class CheckpointOutputBuffer {
 public:
  void append(std::string_view bytes) {
    if (bytes.size() > std::numeric_limits<std::uint32_t>::max() - bytes_.size())
      throw std::runtime_error("Simulation output is too large for the checkpoint.");
    bytes_.append(bytes);
  }

  bool exportCommand(std::string_view command, std::uint64_t tick) const {
    return output_detail::export_command(command, tick, [&](std::ofstream& file) {
      file.write(bytes_.data(), static_cast<std::streamsize>(bytes_.size()));
    });
  }

  friend VerilatedSerialize& operator<<(VerilatedSerialize& save,
                                       const CheckpointOutputBuffer& output) {
    return save << output.bytes_;
  }

  friend VerilatedDeserialize& operator>>(VerilatedDeserialize& restore,
                                         CheckpointOutputBuffer& output) {
    return restore >> output.bytes_;
  }

 private:
  std::string bytes_;
};

// Seal full chunks once. Only the unfinished chunk is serialized into state.bin.
// Wave Workbench provides the per-process scratch directory and owns its cleanup.
class CheckpointOutputFile {
 public:
  CheckpointOutputFile() {
    const char* directory = std::getenv("WAVE_WORKBENCH_OUTPUT_DIRECTORY");
    if (!directory || !*directory)
      throw std::runtime_error("Simulation output needs a private scratch directory.");
    scratch_ = directory;
  }

  void append(std::string_view bytes) {
    while (!bytes.empty()) {
      const auto amount = std::min(bytes.size(), chunkSize - tail_.size());
      tail_.append(bytes.substr(0, amount));
      bytes.remove_prefix(amount);
      if (tail_.size() == chunkSize) {
        std::ofstream chunk(chunkPath(scratch_, count_), std::ios::binary);
        chunk.write(tail_.data(), chunkSize);
        chunk.close();
        if (!chunk) throw std::runtime_error("Cannot seal a simulation output chunk.");
        ++count_;
        tail_.clear();
      }
    }
  }

  bool exportCommand(std::string_view command, std::uint64_t tick) const {
    return output_detail::export_command(command, tick, [&](std::ofstream& file) {
      std::array<char, 64 * 1024> bytes;
      for (std::uint64_t index = 0; index < count_ && file; ++index) {
        std::ifstream in(chunkPath(scratch_, index), std::ios::binary);
        for (std::size_t offset = 0; offset < chunkSize && file; offset += bytes.size()) {
          if (in.read(bytes.data(), bytes.size())) file.write(bytes.data(), bytes.size());
          else file.setstate(std::ios::failbit);
        }
      }
      if (file) file.write(tail_.data(), static_cast<std::streamsize>(tail_.size()));
    });
  }

  friend VerilatedSerialize& operator<<(VerilatedSerialize& save,
                                       const CheckpointOutputFile& output) {
    const auto directory = checkpointDirectory(save.filename());
    if (!std::filesystem::create_directory(directory))
      throw std::runtime_error("Checkpoint output directory already exists.");
    for (std::uint64_t index = 0; index < output.count_; ++index)
      transferChunk(chunkPath(output.scratch_, index), chunkPath(directory, index), true);
    return save << output.count_ << output.tail_;
  }

  friend VerilatedDeserialize& operator>>(VerilatedDeserialize& restore,
                                         CheckpointOutputFile& output) {
    restore >> output.count_ >> output.tail_;
    if (output.tail_.size() >= chunkSize)
      throw std::runtime_error("Invalid checkpoint output tail.");
    const auto directory = checkpointDirectory(restore.filename());
    const bool share = std::getenv("WAVE_WORKBENCH_PRIVATE_CHECKPOINT") != nullptr;
    for (std::uint64_t index = 0; index < output.count_; ++index) {
      const auto source = chunkPath(directory, index);
      if (std::filesystem::file_size(source) != chunkSize)
        throw std::runtime_error("Invalid checkpoint output chunk size.");
      transferChunk(source, chunkPath(output.scratch_, index), share);
    }
    return restore;
  }

 private:
  static constexpr std::size_t chunkSize = 1024 * 1024;
  using Path = std::filesystem::path;

  static Path checkpointDirectory(const std::string& statePath) {
    return Path(statePath).parent_path() / "output";
  }

  static Path chunkPath(const Path& directory, std::uint64_t index) {
    return directory / (std::to_string(index) + ".bin");
  }

  static void transferChunk(const Path& source, const Path& destination, bool share) {
    if (share) {
      std::error_code error;
      std::filesystem::create_hard_link(source, destination, error);
      if (!error) return;
    }
    std::filesystem::copy_file(source, destination);
  }

  Path scratch_;
  std::uint64_t count_ = 0;
  std::string tail_;
};
} // namespace wave_workbench
