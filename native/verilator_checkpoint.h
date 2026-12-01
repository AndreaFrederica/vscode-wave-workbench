// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilated_save.h"
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <string_view>

namespace wave_workbench {
// Call before the first eval(). Driver fields are serialized in the supplied order.
template <class Model, class... DriverState>
bool restore_checkpoint(VerilatedContext& context, Model& model, DriverState&... state) {
  const char* filename = std::getenv("WAVE_WORKBENCH_CHECKPOINT_RESTORE");
  if (!filename) return false;
  VerilatedRestore restore;
  restore.open(filename);
  if (!restore.isOpen()) throw std::runtime_error("Cannot open the Verilator checkpoint.");
  restore >> &context >> model;
  (static_cast<void>(restore >> state), ...);
  restore.close();
  return true;
}

// Call with the model paused after eval(), at the tick reported by the live snapshot.
template <class Model, class... DriverState>
bool checkpoint_command(std::string_view command, std::uint64_t tick,
                        VerilatedContext& context, Model& model, const DriverState&... state) {
  constexpr std::string_view prefix = "checkpoint ";
  if (!command.starts_with(prefix)) return false;
  const std::string filename{command.substr(prefix.size())};
  VerilatedSave save;
  save.open(filename);
  if (!save.isOpen()) {
    std::puts("{\"checkpointError\":\"Cannot write the Verilator checkpoint.\"}");
  } else {
    try {
      save << &context << model;
      (static_cast<void>(save << state), ...);
      save.close();
      std::printf("{\"checkpointSaved\":true,\"tick\":\"%llu\"}\n",
                  static_cast<unsigned long long>(tick));
    } catch (const std::exception& error) {
      std::fprintf(stderr, "Cannot save the Verilator checkpoint: %s\n", error.what());
      std::puts("{\"checkpointError\":\"Cannot write the Verilator checkpoint.\"}");
    }
  }
  std::fflush(stdout);
  return true;
}

// Use at a time-slot entry if the driver has advanced time but has yet to
// consume any inputs, run the model, or apply edits for that slot.
template <class Model, class... DriverState>
bool checkpoint_entry_command(std::string_view command, std::uint64_t committedTick,
                              VerilatedContext& context, Model& model, const DriverState&... state) {
  constexpr std::string_view prefix = "checkpoint-entry ";
  if (!command.starts_with(prefix)) return false;
  struct RestoreTime {
    VerilatedContext& context;
    std::uint64_t tick;
    ~RestoreTime() { context.time(tick); }
  } restoreTime{context, context.time()};
  context.time(committedTick);
  return checkpoint_command(std::string("checkpoint ") + std::string(command.substr(prefix.size())),
                            committedTick, context, model, state...);
}
} // namespace wave_workbench
