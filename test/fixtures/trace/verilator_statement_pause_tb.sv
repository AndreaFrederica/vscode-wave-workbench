// SPDX-License-Identifier: MPL-2.0
`timescale 1ns/1ns
module verilator_statement_pause_tb (
  input logic clk,
  output logic first_q = 0,
  output logic second_q = 0,
  output logic [3:0] indexed_q = 0,
  output logic [1:0][-1:0] matrix_q = 0
);
  bit [3:0] words [-1:0][3:2] /* verilator public_flat_rw */;
`ifdef VERILATOR
  import "DPI-C" function void enter_statement(input int site, input int line,
                                                inout bit first, inout bit second, inout bit [3:0] local_value,
                                                input bit signed [3:0] local_index, inout bit [3:0] indexed,
                                                inout bit [1:0][-1:0] matrix, inout bit [3:0] word_neg_col3,
                                                inout bit [3:0] word_neg_col2, inout bit [3:0] word_zero_col3,
                                                inout bit [3:0] word_zero_col2);
`endif
  task automatic update_cycle;
    bit [3:0] local_value = 4'b0000;
    bit signed [3:0] local_index = -1;
`ifdef VERILATOR
    enter_statement(1, `__LINE__ + 3, first_q, second_q, local_value, local_index, indexed_q, matrix_q,
                    words[-1][3], words[-1][2], words[0][3], words[0][2]);
`endif
    first_q = !first_q;
`ifdef VERILATOR
    enter_statement(2, `__LINE__ + 3, first_q, second_q, local_value, local_index, indexed_q, matrix_q,
                    words[-1][3], words[-1][2], words[0][3], words[0][2]);
`endif
    second_q = first_q ^ second_q ^ local_value[0] ^ indexed_q[local_index + 2] ^ matrix_q[1][local_index]
               ^ words[local_index][3][0];
  endtask
  always @(posedge clk) update_cycle();
endmodule
