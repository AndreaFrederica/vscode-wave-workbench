// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

namespace wave_workbench {
// Call in the simulator's evaluation thread after emitting the matching entry event.
inline void statement_pause(std::uint64_t ordinal, std::string_view snapshot,
                            std::string_view callers = {}, std::string_view locals = {}) {
  std::cout << "{\"statementPause\":" << ordinal << ",\"snapshot\":" << snapshot;
  if (!callers.empty()) std::cout << ",\"callStack\":" << callers;
  if (!locals.empty()) std::cout << ",\"frameLocals\":" << locals;
  std::cout << '}' << std::endl;
  std::string command;
  if (!std::getline(std::cin, command) || command != "resume-statement")
    throw std::runtime_error("Invalid command while paused at a Verilator statement.");
}
} // namespace wave_workbench
