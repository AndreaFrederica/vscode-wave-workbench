// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <cstdio>
#include <string_view>

namespace wave_workbench {
// On success, the caller publishes the updated snapshot at the same tick.
// The driver must leave the model untouched when its write callback rejects a signal.
template <class Write>
bool deposit_command(std::string_view command, Write write) {
  constexpr std::string_view prefix = "deposit ";
  if (!command.starts_with(prefix)) return false;
  command.remove_prefix(prefix.size());
  const auto separator = command.find(' ');
  if (separator != std::string_view::npos && separator > 0) {
    const auto bits = command.substr(separator + 1);
    if (!bits.empty() && bits.find_first_not_of("01") == std::string_view::npos &&
        write(command.substr(0, separator), bits)) return true;
  }
  std::puts("{\"depositError\":\"The Verilator harness rejected this signal or bit width.\"}");
  std::fflush(stdout);
  return false;
}
} // namespace wave_workbench
