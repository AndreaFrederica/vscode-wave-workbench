// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_source_replay_tb.h"
#include "verilator_checkpoint.h"
#include "svdpi.h"
#include <algorithm>
#include <fstream>
#include <iostream>
#include <string>
#include <utility>
#include <vector>

namespace {
std::vector<std::pair<int, bool>> assignments;
}

extern "C" void record_source_assignment(int site, svBit value) {
  assignments.emplace_back(site, value);
}

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vverilator_source_replay_tb model{&context};
  std::uint32_t tick = 0, ordinal = 0;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick, ordinal);
  const bool reverseOrder = std::ifstream("reverse-event-order").good();
  const bool dropEvent = std::ifstream("drop-event").good();
  const bool resetOrdinal = std::ifstream("reset-ordinal").good();
  if (restored && resetOrdinal) ordinal = 0;
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.eval();
    if (reverseOrder) std::reverse(assignments.begin(), assignments.end());
    for (const auto& [site, value] : assignments) {
      if (dropEvent && site == 2) {
        ++ordinal;
        continue;
      }
      std::cout << "{\"execution\":{\"tick\":\"" << tick << "\",\"ordinal\":" << ordinal++
                << ",\"instance\":\"TOP.verilator_source_replay_tb\",\"processId\":\"writes\","
                << "\"kind\":\"assignment-evaluated\",\"statementId\":\"write." << site
                << "\",\"signal\":\"" << (site == 1 ? "first_q" : "second_q")
                << "\",\"writeKind\":\"blocking\",\"value\":\"" << unsigned(value) << "\"}}\n";
    }
    assignments.clear();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick, ordinal)) continue;
    if (command == "advance" && tick < 12) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 2;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":true,"
              << "\"executionEvents\":true,\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"nextEventOrdinal\":" << ordinal
              << ",\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == 12 ? "true" : "false")
              << ",\"values\":{\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.first_q\":\"" << unsigned(model.first_q)
              << "\",\"TOP.second_q\":\"" << unsigned(model.second_q) << "\"}}}" << std::endl;
  }
  model.final();
}
