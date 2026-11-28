// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilator_checkpoint.h"
#include <charconv>
#include <fstream>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

namespace wave_workbench {
// Rows contain decimal delivery tick, capture sequence and payload.
// Declare the log in stimulusFiles before launching the replay.
class RecordedInputReplay {
 public:
  struct Input {
    std::uint64_t tick;
    std::uint64_t sequence;
    std::uint64_t value;
  };

  explicit RecordedInputReplay(const std::string& filename) {
    std::ifstream log(filename);
    if (!log) throw std::runtime_error("Cannot open recorded simulation inputs: " + filename);
    for (std::string line; std::getline(log, line);) {
      std::istringstream fields(line);
      Input input{};
      std::string extra;
      if (!readNumber(fields, input.tick) || !readNumber(fields, input.sequence) ||
          !readNumber(fields, input.value) || (fields >> extra) ||
          input.sequence != inputs_.size() ||
          (!inputs_.empty() && input.tick < inputs_.back().tick))
        throw std::runtime_error("Invalid recorded simulation input at line " +
                                 std::to_string(inputs_.size() + 1) + ".");
      inputs_.push_back(input);
    }
    if (!log.eof() || log.bad()) throw std::runtime_error("Cannot read recorded simulation inputs.");
  }

  // Call until the current slot is empty. Values within a slot stay in capture order.
  std::optional<Input> take(std::uint64_t tick) {
    if (next_ == inputs_.size() || inputs_[next_].tick > tick) return std::nullopt;
    if (inputs_[next_].tick < tick)
      throw std::runtime_error("Missed recorded input at tick " +
                               std::to_string(inputs_[next_].tick) + ".");
    return inputs_[next_++];
  }

  std::uint64_t position() const { return next_; }

  friend VerilatedSerialize& operator<<(VerilatedSerialize& save,
                                       const RecordedInputReplay& replay) {
    return save << replay.next_;
  }

  friend VerilatedDeserialize& operator>>(VerilatedDeserialize& restore,
                                         RecordedInputReplay& replay) {
    std::uint64_t next;
    restore >> next;
    if (next > replay.inputs_.size())
      throw std::runtime_error("Recorded input checkpoint is outside the log.");
    replay.next_ = next;
    return restore;
  }

 private:
  static bool readNumber(std::istream& fields, std::uint64_t& value) {
    std::string word;
    if (!(fields >> word)) return false;
    const auto end = word.data() + word.size();
    const auto read = std::from_chars(word.data(), end, value);
    return read.ec == std::errc{} && read.ptr == end;
  }

  std::vector<Input> inputs_;
  std::uint64_t next_ = 0;
};
} // namespace wave_workbench
