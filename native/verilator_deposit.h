// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <charconv>
#include <cstdint>
#include <cstdio>
#include <initializer_list>
#include <optional>
#include <string_view>
#include <utility>

namespace wave_workbench {
struct PackedSignalSelection {
  unsigned width;
  unsigned shift;

  std::uint64_t mask() const {
    return (UINT64_MAX >> (64 - width)) << shift;
  }
};

// Map packed HDL coordinates to the generated model's flat bit positions.
inline std::optional<PackedSignalSelection> packed_signal_selection(
    std::string_view target, std::string_view signal, std::initializer_list<std::pair<int, int>> dimensions) {
  if (!target.starts_with(signal) || dimensions.size() == 0) return {};
  target.remove_prefix(signal.size());
  const auto size = [](int left, int right) {
    return left <= right ? static_cast<std::int64_t>(right) - left + 1
                         : static_cast<std::int64_t>(left) - right + 1;
  };
  unsigned total = 1;
  for (const auto& [left, right] : dimensions) {
    const auto width = size(left, right);
    if (width > 64 / total) return {};
    total *= width;
  }
  unsigned remaining = total;
  unsigned start_offset = 0;
  const auto read = [](std::string_view text, int& index) {
    if (text.empty()) return false;
    const auto end = text.data() + text.size();
    const auto result = std::from_chars(text.data(), end, index);
    return result.ec == std::errc{} && result.ptr == end;
  };
  for (const auto& [left, right] : dimensions) {
    if (target.empty()) return PackedSignalSelection{remaining, total - start_offset - remaining};
    const auto close = target.find(']');
    if (target.front() != '[' || close == std::string_view::npos) return {};
    const auto coordinate = target.substr(1, close - 1);
    target.remove_prefix(close + 1);
    const auto colon = coordinate.find(':');
    if (colon != std::string_view::npos && !target.empty()) return {};
    int first{}, last{};
    if (!read(coordinate.substr(0, colon), first)) return {};
    last = first;
    if (colon != std::string_view::npos && !read(coordinate.substr(colon + 1), last)) return {};
    const auto direction = left <= right ? 1 : -1;
    const auto start = (static_cast<std::int64_t>(first) - left) * direction;
    const auto finish = (static_cast<std::int64_t>(last) - left) * direction;
    const auto width = size(left, right);
    if (start < 0 || finish < start || finish >= width) return {};
    remaining /= width;
    start_offset += start * remaining;
    if (target.empty()) {
      const auto selected = static_cast<unsigned>(finish - start + 1) * remaining;
      return PackedSignalSelection{selected, total - start_offset - selected};
    }
  }
  return {};
}

inline std::optional<PackedSignalSelection> packed_signal_selection(
    std::string_view target, std::string_view signal, int left, int right) {
  return packed_signal_selection(target, signal, {{left, right}});
}

namespace detail {
template <class Write>
bool write_signal_value(std::string_view arguments, Write write) {
  const auto separator = arguments.find(' ');
  if (separator == std::string_view::npos || separator == 0) return false;
  const auto bits = arguments.substr(separator + 1);
  return !bits.empty() && bits.find_first_not_of("01") == std::string_view::npos &&
         write(arguments.substr(0, separator), bits);
}
} // namespace detail

// On success, the caller publishes the updated snapshot at the same tick.
// The driver must leave the model untouched when its write callback rejects a signal.
template <class Write>
bool deposit_command(std::string_view command, Write write) {
  constexpr std::string_view prefix = "deposit ";
  if (!command.starts_with(prefix)) return false;
  command.remove_prefix(prefix.size());
  if (detail::write_signal_value(command, write)) return true;
  std::puts("{\"depositError\":\"The Verilator harness rejected this signal or bit width.\"}");
  std::fflush(stdout);
  return false;
}
} // namespace wave_workbench
