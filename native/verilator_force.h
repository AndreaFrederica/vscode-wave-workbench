// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilator_deposit.h"

namespace wave_workbench {
// On success, publish an end-of-slot snapshot with the effective values and active forces.
template <class Force, class Release>
bool force_command(std::string_view command, Force force, Release release) {
  if (command.starts_with("force ")) {
    if (detail::write_signal_value(command.substr(6), force)) return true;
  } else if (command.starts_with("release ")) {
    const auto name = command.substr(8);
    if (!name.empty() && name.find(' ') == std::string_view::npos && release(name)) return true;
  } else {
    return false;
  }
  std::puts("{\"forceError\":\"The Verilator harness rejected this force or release.\"}");
  std::fflush(stdout);
  return false;
}
} // namespace wave_workbench
