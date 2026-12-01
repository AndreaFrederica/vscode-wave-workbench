// SPDX-License-Identifier: MPL-2.0
#include "Vprim_arbiter_ppc.h"
#include "verilator_checkpoint.h"
#include "verilator_deposit.h"
#include <bitset>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

int main(int argc, char** argv) {
  VerilatedContext context;
  context.commandArgs(argc, argv);
  Vprim_arbiter_ppc arbiter{&context};
  std::ifstream source{"requests.txt"};
  std::vector<unsigned> requests;
  for (unsigned request; source >> request;) requests.push_back(request);
  if (requests.size() < 6) return 1;
  std::uint32_t next = 0;
  const bool restored = wave_workbench::restore_checkpoint(context, arbiter, next);
  if (restored && (next >= requests.size() || context.time() + 1 != next)) return 2;
  const auto advance = [&] {
    context.time(next);
    arbiter.clk_i = next & 1;
    arbiter.rst_ni = next != 1;
    arbiter.req_chk_i = 0;
    arbiter.ready_i = next != 6;
    arbiter.req_i = requests[next];
    arbiter.eval();
    ++next;
  };
  if (!restored) advance();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, context.time(), context, arbiter, next))
      continue;
    if (command.starts_with("deposit ")) {
      if (!wave_workbench::deposit_command(command, [&](std::string_view name, std::string_view bits) {
        if (name != "TOP.req_i" || bits.size() != 4) return false;
        arbiter.req_i = std::bitset<4>{std::string{bits}}.to_ulong();
        arbiter.eval();
        return true;
      })) continue;
    } else {
      if (command == "advance" && next < requests.size()) advance();
      else if (command != "current" && command != "advance") return 3;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"persistentCheckpoints\":true,"
              << "\"depositSignals\":[\"TOP.req_i\"],"
              << "\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"tick\":\"" << context.time() << "\",\"scale\":\"1ns\",\"done\":"
              << (next == requests.size() ? "true" : "false")
              << ",\"values\":{\"TOP.clk_i\":\"" << unsigned(arbiter.clk_i)
              << "\",\"TOP.req_i\":\"" << std::bitset<4>(arbiter.req_i)
              << "\",\"TOP.gnt_o\":\"" << std::bitset<4>(arbiter.gnt_o)
              << "\"}}}" << std::endl;
  }
  arbiter.final();
}
