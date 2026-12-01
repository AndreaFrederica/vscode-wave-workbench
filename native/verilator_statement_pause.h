// SPDX-License-Identifier: MPL-2.0
#pragma once

#include <cstdint>
#include <functional>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>

namespace wave_workbench {
inline void publish_statement_pause(std::uint64_t ordinal, std::string_view snapshot,
                                    std::string_view callers, std::string_view locals) {
  std::cout << "{\"statementPause\":" << ordinal << ",\"snapshot\":" << snapshot;
  if (!callers.empty()) std::cout << ",\"callStack\":" << callers;
  if (!locals.empty()) std::cout << ",\"frameLocals\":" << locals;
  std::cout << '}' << std::endl;
}

// Call in the simulator's evaluation thread after emitting the matching entry event.
inline void statement_pause(std::uint64_t ordinal, std::string_view snapshot,
                            std::string_view callers = {}, std::string_view locals = {}) {
  publish_statement_pause(ordinal, snapshot, callers, locals);
  std::string command;
  if (!std::getline(std::cin, command) || command != "resume-statement")
    throw std::runtime_error("Invalid command while paused at a Verilator statement.");
}

// The editor updates the current DPI arguments or other harness-owned writable values.
template <class Snapshot, class Edit>
void editable_statement_pause(std::uint64_t ordinal, Snapshot snapshot, Edit edit,
                              std::function<std::string()> locals = {},
                              std::function<bool(std::string_view)> read = {}) {
  const auto publish = [&] {
    publish_statement_pause(ordinal, snapshot(), {}, locals ? locals() : std::string{});
  };
  publish();
  for (std::string command; std::getline(std::cin, command);) {
    if (command == "resume-statement") return;
    if (read && read(command)) continue;
    if (!command.starts_with("deposit "))
      throw std::runtime_error("Invalid command while paused at a Verilator statement.");
    if (edit(command)) publish();
  }
  throw std::runtime_error("Input closed while paused at a Verilator statement.");
}
} // namespace wave_workbench
