// SPDX-License-Identifier: MPL-2.0
#include "Vverilator_async_replay_tb.h"
#include "verilator_input_replay.h"
#include <bitset>
#include <future>
#include <iostream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

void capture() {
  const std::vector<std::pair<unsigned, unsigned>> delivered{
      {1, 42}, {5, 5}, {5, 28}, {9, 255}, {9, 0}, {9, 13}, {13, 65}, {17, 90}};
  std::ofstream log("inputs.log", std::ios::binary | std::ios::trunc);
  std::size_t sequence = 0;
  for (const auto& [tick, value] : delivered) {
    auto worker = std::async(std::launch::async, [value] { return value; });
    log << tick << ' ' << sequence++ << ' ' << worker.get() << '\n';
  }
  log.close();
  if (!log) throw std::runtime_error("Cannot seal captured simulation inputs.");
}

int main(int argc, char** argv) {
  if (argc == 2 && std::string_view(argv[1]) == "--capture") {
    capture();
    return 0;
  }
  VerilatedContext context;
  Vverilator_async_replay_tb model{&context};
  wave_workbench::RecordedInputReplay replay("inputs.log");
  std::uint32_t tick = 0;
  const bool restored = wave_workbench::restore_checkpoint(context, model, tick, replay);
  const auto evaluate = [&] {
    context.time(tick);
    model.clk = tick & 1;
    model.count = 0;
    model.payload = 0;
    while (const auto input = replay.take(tick)) {
      const auto bits = std::bitset<64>(input->value).to_string();
      std::cout << "{\"execution\":{\"tick\":\"" << tick << "\",\"ordinal\":" << input->sequence
                << ",\"kind\":\"external-observation\",\"instance\":\"TOP.verilator_async_replay_tb\","
                << "\"signal\":\"signature\",\"externalSteps\":[{\"statementId\":\"input.delivery\","
                << "\"operation\":\"input delivery\",\"value\":\"" << bits
                << "\",\"captured\":{\"tick\":\"" << input->tick << "\",\"ordinal\":" << input->sequence
                << "}}]}}\n";
      ++model.count;
      model.payload = (model.payload * 33) ^ static_cast<std::uint32_t>(input->value);
    }
    model.eval();
  };
  if (!restored) evaluate();
  for (std::string command; std::getline(std::cin, command);) {
    if (wave_workbench::checkpoint_command(command, tick, context, model, tick, replay)) continue;
    if (command == "advance" && tick < 22) {
      ++tick;
      evaluate();
    } else if (command != "current" && command != "advance") {
      return 2;
    }
    std::cout << "{\"snapshot\":{\"schemaVersion\":1,\"executionEvents\":true,"
              << "\"persistentCheckpoints\":true,\"nextEventOrdinal\":" << replay.position()
              << ",\"restoredCheckpoint\":" << (restored ? "true" : "false")
              << ",\"tick\":\"" << tick << "\",\"scale\":\"1ns\",\"done\":"
              << (tick == 22 ? "true" : "false")
              << ",\"values\":{\"TOP.clk\":\"" << unsigned(model.clk)
              << "\",\"TOP.accepted\":\"" << std::bitset<32>(model.accepted)
              << "\",\"TOP.signature\":\"" << std::bitset<32>(model.signature) << "\"}}}" << std::endl;
  }
  model.final();
}
