// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_statement_pause_tb.h"
#include "verilator_checkpoint.h"
#include "verilator_statement_pause.h"
#include "svdpi.h"
#include <fstream>
#include <sstream>

namespace {
std::uint32_t tick = 0, ordinal = 0;
bool restored = false;
bool alterSample = false;

std::string snapshot(unsigned clk, unsigned first, unsigned second) {
  std::ostringstream out;
  out << "{\"schemaVersion\":1,\"persistentCheckpoints\":true,\"executionEvents\":true,"
      << "\"statementEntryEvents\":true,\"interactiveStatements\":true,"
      << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
      << ",\"nextEventOrdinal\":" << ordinal << ",\"tick\":\"" << tick
      << "\",\"scale\":\"1ns\",\"done\":" << (tick == 12 ? "true" : "false")
      << ",\"values\":{\"TOP.clk\":\"" << clk << "\",\"TOP.first_q\":\"" << first
      << "\",\"TOP.second_q\":\"" << second << "\"}}";
  return out.str();
}
}

extern "C" void enter_statement(int site, int line, svBit first, svBit second) {
  const auto entry = ordinal++;
  std::cout << "{\"execution\":{\"tick\":\"" << tick << "\",\"ordinal\":" << entry
            << ",\"instance\":\"TOP.verilator_statement_pause_tb\",\"writeKind\":\"blocking\","
            << "\"kind\":\"assignment-entered\",\"statementId\":\"verilator-" << site
            << "\",\"statementSite\":{\"file\":\"verilator_statement_pause_tb.sv\",\"line\":" << line << "}}}\n";
  wave_workbench::statement_pause(entry, snapshot(tick & 1, first, second ^ alterSample));
}

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vverilator_statement_pause_tb model{&context};
  restored = wave_workbench::restore_checkpoint(context, model, tick, ordinal);
  alterSample = restored && std::ifstream("alter-statement-sample").good();
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.eval();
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
    std::cout << "{\"snapshot\":" << snapshot(model.clk, model.first_q, model.second_q)
              << '}' << std::endl;
  }
  model.final();
}
