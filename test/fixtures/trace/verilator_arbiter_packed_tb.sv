// SPDX-License-Identifier: MPL-2.0
module verilator_arbiter_packed_tb (
  input logic clk_i,
  input logic rst_ni,
  input logic req_chk_i,
  input logic ready_i,
  input logic [1:0][-1:0] req_i /* verilator forceable */,
  output logic [3:0] gnt_o
);
  prim_arbiter_ppc #(.N(4), .EnDataPort(0)) dut (
    .clk_i, .rst_ni, .req_chk_i, .ready_i, .req_i, .gnt_o,
    .data_i('{default: '0}), .idx_o(), .valid_o(), .data_o()
  );
endmodule
