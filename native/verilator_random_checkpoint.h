// SPDX-License-Identifier: MPL-2.0
#pragma once

#include "verilator_checkpoint.h"
#include <string>

namespace wave_workbench {
// Serialize the RNG used by a model evaluated on this thread.
struct VerilatorThreadRandomState {
  const VerilatedModel& model;

  VlRNG& rng() const {
    if (model.threads() != 1 || Verilated::threadContextp() != model.contextp())
      throw std::runtime_error("Random checkpoints require a single-threaded model on its evaluation thread.");
    return VlRNG::vl_thread_rng();
  }
};

inline VerilatedSerialize& operator<<(VerilatedSerialize& save,
                                     const VerilatorThreadRandomState& state) {
  return save << state.rng().get_randstate();
}

inline VerilatedDeserialize& operator>>(VerilatedDeserialize& restore,
                                       VerilatorThreadRandomState& state) {
  auto& rng = state.rng();
  std::string saved;
  restore >> saved;
  rng.set_randstate(saved);
  if (rng.get_randstate() != saved)
    throw std::runtime_error("Invalid Verilator thread random state.");
  return restore;
}
} // namespace wave_workbench
