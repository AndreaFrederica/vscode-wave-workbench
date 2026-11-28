// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_random_replay_tb.h"
#include "verilator_random_checkpoint.h"
#include <bitset>
#include <random>
#include <sstream>
#include <string>
#include <string_view>
#include <iostream>

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vverilator_random_replay_tb model{&context};
  wave_workbench::VerilatorThreadRandomState threadRng{model};
  std::mt19937 driver{1051};
  std::string driverState;
  std::uint32_t tick = 0;
  bool saveThreadRng = true;
  for (int argument = 1; argument < argc; ++argument)
    if (std::string_view{argv[argument]} == "+skip-thread-rng") saveThreadRng = false;
  const bool restored = saveThreadRng
    ? wave_workbench::restore_checkpoint(context, model, tick, driverState, threadRng)
    : wave_workbench::restore_checkpoint(context, model, tick, driverState);
  if (restored) {
    std::istringstream state{driverState};
    state.imbue(std::locale::classic());
    if (!(state >> driver)) return 2;
  }
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.reset = tick <= 1;
    model.driver = driver();
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (command.starts_with("checkpoint ")) {
      std::ostringstream state;
      state.imbue(std::locale::classic());
      state << driver;
      driverState = state.str();
      if (saveThreadRng) {
        wave_workbench::checkpoint_command(command, tick, context, model, tick, driverState, threadRng);
      } else {
        wave_workbench::checkpoint_command(command, tick, context, model, tick, driverState);
      }
      continue;
    }
    if (command == "advance" && tick < 32) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 3;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":true,"
              << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == 32 ? "true" : "false")
              << ",\"values\":{\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.driver\":\"" << std::bitset<32>(model.driver)
              << "\",\"TOP.rtl_draw\":\"" << std::bitset<32>(model.rtl_draw)
              << "\",\"TOP.bounded_draw\":\"" << std::bitset<32>(model.bounded_draw) << "\"}}}" << std::endl;
  }
  model.final();
}
